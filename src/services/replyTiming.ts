import { SessionStage } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { isSocial } from '../lib/channel';
import { botOnDuty, replyDelayMs } from '../lib/replyHours';
import { accessState } from '../plans';
import { loadConfig, UNSUPPORTED_MEDIA_MESSAGE, type BotConfig } from './botConfig';
import { handleIncomingMessage, isOptOut, openSession } from './engine';
import { startHandoff, wantsHuman } from './handoff';
import { markSeen, sendTextMessage, transportReady } from './transport';

/**
 * Reply delay and reply hours. A message that must not be answered yet is marked on its chat (replyDueAt, replySince) instead of
 * being kept in memory, so a restart or a deploy never loses a waiting customer. The worker below answers it when the time has come
 * and the bot is on duty. A person taking over, or replying from the phone, clears the mark.
 */

/** Keep waiting this long after the customer's latest message: they may still be typing */
const TYPING_MS = 2500;
/** Meta accepts a reply only within 24 hours of the customer's last message */
const SOCIAL_WINDOW_MS = 23.5 * 3_600_000;

const answers = (cfg: BotConfig) => cfg.ws.botEnabled && accessState(cfg.ws).active && cfg.services.length > 0;
export const NOT_HELD = { replyDueAt: null, replySince: null } as const;

/**
 * Called for every customer message after it was stored in the chat log (receivedAt: taken before storing it).
 * True when the answer is held back; false when the message should be handled now.
 */
export async function holdReply(workspaceId: string, phone: string, name: string | undefined, text: string, receivedAt: Date): Promise<boolean> {
  const cfg = await loadConfig(workspaceId);
  if (!answers(cfg)) return false; // the engine stays silent by itself
  const onDuty = botOnDuty(cfg.ws);
  const delay = replyDelayMs(cfg.ws);
  const chat = { workspaceId, phoneNumber: phone };
  if (isOptOut(text)) {
    // STOP is honoured at once, whatever the hour, and nothing held is answered after it
    await prisma.session.updateMany({ where: chat, data: NOT_HELD });
    return false;
  }
  if (onDuty && delay === 0) {
    // Earlier messages may still be in the queue (the bot's hours just began): this one joins them, so they get one answer
    const joined = await prisma.session.updateMany({ where: { ...chat, replyDueAt: { not: null }, isAgentPaused: false }, data: { replyDueAt: new Date(Date.now() + TYPING_MS) } });
    return joined.count > 0;
  }

  const opened = await openSession(cfg, phone, name, text);
  if (!opened) return false;
  const s = opened.session;
  if (s.isAgentPaused || s.stage === SessionStage.AGENT_TAKEOVER) return false;

  // Asking for a person never waits: the team is alerted now. Off duty the bot says nothing itself.
  if (cfg.ws.handoffEnabled && wantsHuman(text)) {
    if (onDuty) return false;
    await startHandoff(cfg, workspaceId, phone, s.id, { capturing: false });
    return true;
  }

  const now = Date.now();
  // The wait counts from the first unanswered message, so a customer who keeps writing is not put off for ever
  const due = Math.max(s.replyDueAt?.getTime() ?? now + delay, now + TYPING_MS);
  await prisma.session.updateMany({ where: { id: s.id, isAgentPaused: false }, data: { replyDueAt: new Date(due), replySince: s.replySince ?? receivedAt } });
  return true;
}

/** A photo, voice note...: ask the customer to type, under the same rules as any other answer. */
export async function answerMedia(workspaceId: string, phone: string): Promise<void> {
  const maySpeak = async () => {
    const cfg = await loadConfig(workspaceId);
    if (!answers(cfg) || !botOnDuty(cfg.ws)) return null;
    const s = await prisma.session.findUnique({ where: { workspaceId_phoneNumber: { workspaceId, phoneNumber: phone } }, select: { isAgentPaused: true, stage: true } });
    return s?.isAgentPaused || s?.stage === SessionStage.AGENT_TAKEOVER ? null : cfg;
  };
  const speak = async () => {
    if (!(await maySpeak())) return;
    await markSeen(workspaceId, phone);
    await sendTextMessage(workspaceId, phone, UNSUPPORTED_MEDIA_MESSAGE);
  };
  const cfg = await maySpeak();
  if (!cfg) return;
  const delay = replyDelayMs(cfg.ws);
  if (delay === 0) return speak();
  setTimeout(() => speak().catch((e) => console.error('[reply timing] could not answer an attachment:', (e as Error).message)), delay).unref();
}

// ---------- worker ----------

/** Chats answered at the same time per business. Keeps the morning queue from going out as one burst, which WhatsApp dislikes. */
const PER_TICK = 2;
const busy = new Set<string>();

async function answerHeld(s: { id: string; workspaceId: string; phoneNumber: string; contactName: string | null; replyDueAt: Date | null; replySince: Date | null }): Promise<boolean> {
  // Claim first: an answer is never sent twice, and a message arriving from here on starts its own wait
  const claimed = await prisma.session.updateMany({ where: { id: s.id, replyDueAt: s.replyDueAt, isAgentPaused: false }, data: NOT_HELD });
  if (claimed.count === 0) return false;
  const rows = await prisma.webhookLog.findMany({
    where: { workspaceId: s.workspaceId, phoneNumber: s.phoneNumber, direction: 'INBOUND', createdAt: { gte: s.replySince ?? s.replyDueAt! } },
    orderBy: { createdAt: 'asc' },
    select: { payload: true, createdAt: true }
  });
  // attachments were dealt with when they arrived
  const texts = rows.map((r) => r.payload as { text?: string; media?: unknown; attachment?: boolean }).filter((p) => p?.text && !p.media && !p.attachment).map((p) => p.text!);
  if (texts.length === 0) return false;
  if (isSocial(s.phoneNumber) && Date.now() - rows[rows.length - 1].createdAt.getTime() > SOCIAL_WINDOW_MS) {
    console.warn(`[reply timing] ${s.workspaceId.slice(0, 8)}: a held Instagram / Facebook message is past Meta's 24 hours, left for the team`);
    return false;
  }
  await handleIncomingMessage(s.workspaceId, s.phoneNumber, s.contactName ?? undefined, texts.join('\n'), undefined, true);
  return true;
}

/** Answers the held chats whose time has come. Returns how many it answered. */
export async function replyTimingTick(now = new Date()): Promise<number> {
  const due = await prisma.session.findMany({ where: { replyDueAt: { lte: now }, isAgentPaused: false }, distinct: ['workspaceId'], select: { workspaceId: true } });
  const counts = await Promise.all(
    due.map(async ({ workspaceId }) => {
      if (busy.has(workspaceId)) return 0;
      busy.add(workspaceId);
      try {
        const cfg = await loadConfig(workspaceId);
        if (!botOnDuty(cfg.ws, now)) return 0; // stays held until the bot's hours begin
        const sessions = await prisma.session.findMany({
          // while WhatsApp reconnects its chats wait; Instagram and Facebook do not depend on it
          where: { workspaceId, replyDueAt: { lte: now }, isAgentPaused: false, ...(transportReady(workspaceId) ? {} : { OR: [{ phoneNumber: { startsWith: 'ig:' } }, { phoneNumber: { startsWith: 'fb:' } }] }) },
          orderBy: { replyDueAt: 'asc' },
          take: PER_TICK
        });
        const done = await Promise.all(sessions.map((s) => answerHeld(s).catch((e) => (console.error(`[reply timing] ${workspaceId.slice(0, 8)}: could not answer:`, (e as Error).message), false))));
        return done.filter(Boolean).length;
      } finally {
        busy.delete(workspaceId);
      }
    })
  );
  return counts.reduce((a, b) => a + b, 0);
}

export function startReplyTiming(): { stop(): void } {
  const t = setInterval(() => replyTimingTick().catch((e) => console.error('[reply timing] pass failed:', e)), 3000);
  return { stop: () => clearInterval(t) };
}
