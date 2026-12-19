import { prisma } from '../lib/prisma';
import { logMessage } from './transport';
import { answerMedia, holdReply } from './replyTiming';
import { handleIncomingMessage } from './engine';
import { chunkText, plainText, socialKey } from './meta';
import { getSetting, setSetting } from './settings';
import * as zernio from './zernio';

/**
 * Instagram and Facebook Messenger chats that reach the bot through Zernio (for businesses that connected their accounts
 * there, not through Wappo's own Meta login). The customer's chat key is the same "ig:<account>:<who>" shape the Meta route
 * uses, with the Zernio account id and the Zernio conversation id in the two slots; replies go back through that conversation.
 * Opt-in per business: connecting an account for posting must not start answering its DMs on its own.
 */
const STORE = 'zernioDmOn';

export const dmEnabled = async (workspaceId: string) => !!(await getSetting<Record<string, boolean>>(STORE, {}))[workspaceId];
export async function setDmEnabled(workspaceId: string, on: boolean): Promise<void> {
  const all = { ...(await getSetting<Record<string, boolean>>(STORE, {})) };
  if (on) all[workspaceId] = true;
  else delete all[workspaceId];
  await setSetting(STORE, all);
}

export interface InboundDm {
  channel: 'ig' | 'fb';
  accountId: string;
  conversationId: string;
  messageId: string;
  text: string;
  name: string;
  media: boolean;
  /** Another app owns the conversation: the bot must stay out of it */
  standby: boolean;
}

/** The customer's message in a message.received event, or null for anything else (our own replies, other platforms, other events) */
export function parseZernioDm(body: any): InboundDm | null {
  const type = String(body?.type ?? body?.event ?? '');
  if (type !== 'message.received') return null;
  const obj = body?.data?.object ?? body?.data ?? body ?? {};
  const m = obj.message ?? obj;
  const channel = m.platform === 'instagram' ? 'ig' : m.platform === 'facebook' ? 'fb' : null;
  const accountId = String((obj.account ?? body?.account)?.accountId ?? (obj.account ?? body?.account)?.id ?? m.accountId ?? '');
  const conversationId = String(m.conversationId ?? '');
  if (!channel || !accountId || !conversationId) return null;
  if (m.direction && m.direction !== 'incoming') return null;
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  const media = !text && Array.isArray(m.attachments) && m.attachments.length > 0;
  if (!text && !media) return null;
  const s = m.sender ?? {};
  return {
    channel,
    accountId,
    conversationId,
    messageId: String(m.platformMessageId ?? m.id ?? body?.id ?? ''),
    text: text.slice(0, 2000),
    name: String(s.name || s.username || '').slice(0, 80),
    media,
    standby: !!(m.metadata?.standby ?? obj.metadata?.standby ?? body?.metadata?.standby)
  };
}

/** Hands one customer DM to the conversation engine. Returns true when the bot took it. */
export async function handleZernioDm(workspaceId: string, dm: InboundDm): Promise<boolean> {
  if (dm.standby || !(await dmEnabled(workspaceId))) return false;
  // a business that also linked the same channels through Meta already gets these messages from Meta
  if (await prisma.metaConnection.findFirst({ where: { workspaceId }, select: { workspaceId: true } })) return false;
  const key = socialKey(dm.channel, dm.accountId, dm.conversationId);
  if (dm.media) {
    await logMessage(workspaceId, key, 'INBOUND', '📎 Attachment (open it in the Instagram or Messenger app)', dm.messageId, { attachment: true });
    void answerMedia(workspaceId, key).catch((e) => console.error('[zernio dm] attachment answer failed:', (e as Error).message));
    return true;
  }
  const receivedAt = new Date();
  await logMessage(workspaceId, key, 'INBOUND', dm.text, dm.messageId);
  if (await holdReply(workspaceId, key, dm.name || undefined, dm.text, receivedAt)) return true;
  void handleIncomingMessage(workspaceId, key, dm.name || undefined, dm.text, dm.messageId, true).catch((e) => console.error('[zernio dm] could not handle a message:', (e as Error).message));
  return true;
}

/** Sends the bot's reply through the Zernio conversation (the chat key's last part) */
export async function sendViaZernio(workspaceId: string, channel: 'ig' | 'fb', conversationId: string, text: string): Promise<void> {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { zernioProfileId: true } });
  if (!ws?.zernioProfileId) throw new Error('That Instagram account or Page is not connected for this business any more');
  for (const part of chunkText(plainText(text), channel === 'ig' ? 950 : 1900)) {
    await zernio.sendMessage(conversationId, part);
  }
}
