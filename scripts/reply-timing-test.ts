// Reply delay, reply hours, the queue of chats waiting for a person, take-over, and blue ticks.
// Runs the real WhatsApp class on a fake socket and the real dashboard API (no WhatsApp, no Gemini).
// Usage: npx tsx scripts/reply-timing-test.ts   (needs DATABASE_URL)
import dotenv from 'dotenv';
dotenv.config();
process.env.GEMINI_API_KEY = '';
process.env.WA_TYPING = '0';
process.env.WA_DEBOUNCE_MS = '50';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'x'.repeat(40);
import Fastify from 'fastify';
import { prisma } from '../src/lib/prisma';
import { signSession } from '../src/lib/auth';
import { registerAdmin } from '../src/admin';
import { waFor } from '../src/services/whatsapp';
import { saveServices, invalidateConfig } from '../src/services/botConfig';
import { replyTimingTick } from '../src/services/replyTiming';
import { getTemplate } from '../src/templates';

const ok = (c: any, m: string) => { if (!c) throw new Error('FAIL: ' + m); console.log('  ok -', m); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const later = (sec: number) => new Date(Date.now() + sec * 1000);

(async () => {
  const run = Date.now().toString(36);
  const W = (await prisma.workspace.create({ data: { slug: `rt-${run}`, name: 'T', businessName: 'Test Co', plan: 'internal', planStatus: 'active', botEnabled: true, timezone: 'UTC' } })).id;
  await saveServices(W, getTemplate('generic').services);
  const set = async (data: any) => { await prisma.workspace.update({ where: { id: W }, data }); invalidateConfig(W); };

  const conn: any = waFor(W);
  const sent: { jid: string; text: string }[] = [];
  const ticks: string[] = [];
  let n = 0;
  conn.status = 'ready';
  conn.sock = {
    presenceSubscribe: async () => {}, sendPresenceUpdate: async () => {},
    readMessages: async (keys: any[]) => void ticks.push(...keys.map((k) => k.id)),
    sendMessage: async (jid: string, c: any) => { sent.push({ jid, text: c.text }); return { key: { id: `out-${run}-${++n}` } }; }
  };
  const say = async (phone: string, text: string, message?: any) => {
    const id = `in-${run}-${++n}`;
    await conn.onMessage({ key: { remoteJid: `${phone}@s.whatsapp.net`, id }, message: message ?? { conversation: text }, pushName: 'Asha' }, 'notify');
    await sleep(350);
    return id;
  };
  const got = (phone: string) => sent.filter((s) => s.jid.startsWith(phone)).map((s) => s.text);
  const chat = (phone: string) => prisma.session.findUniqueOrThrow({ where: { workspaceId_phoneNumber: { workspaceId: W, phoneNumber: phone } } });

  const app = Fastify();
  registerAdmin(app, { getQr: async () => null });
  await app.ready();
  const user = await prisma.adminUser.create({ data: { email: `rt-${run}@example.com`, passwordHash: 'x', workspaceId: W, role: 'owner' } });
  const cookie = `mns_admin=${signSession(user.id)}`;
  const call = async (method: any, url: string, payload?: any) => { const r = await app.inject({ method, url: `/admin/api${url}`, headers: { cookie }, ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.json() as any }; };
  const contact = async (phone: string) => (await call('GET', '/contacts')).body.contacts.find((c: any) => c.phone === phone);

  console.log('[no delay: as before]');
  let id = await say('911', 'hi');
  ok(got('911').length === 1 && ticks.includes(id), 'answered at once, and the message is shown as read');

  console.log('[asking for a person]');
  id = await say('911', 'I want to talk to a real person');
  ok(got('911').length === 2 && ticks.includes(id), 'the bot says it passes the chat on');
  const q1 = await say('911', 'hello? anyone?');
  const q2 = await say('911', '', { imageMessage: {} });
  ok(got('911').length === 2, 'then it stays silent, for text and for photos');
  ok(!ticks.includes(q1) && !ticks.includes(q2), 'and the waiting messages get NO blue ticks');
  let c = await contact('911');
  ok(c.waiting && !c.botActive && c.unread >= 2, 'the chat is in the queue with its messages unread');
  ok((await call('POST', '/contacts/911/read')).body.ok === false && (await contact('911')).unread >= 2 && !ticks.includes(q1), 'looking into it does not open it');
  ok((await call('POST', '/contacts/911/send', { text: 'x' })).status === 409, 'nobody can reply before taking over');

  console.log('[take over and back]');
  await call('PATCH', '/contacts/911', { paused: true });
  c = await contact('911');
  ok(!c.waiting && !c.botActive && c.unread === 0 && c.takenOverBy === user.email, 'taken over: out of the queue, read, and everyone sees by whom');
  ok(ticks.includes(q1) && ticks.includes(q2), 'now the customer sees blue ticks');
  ok((await call('POST', '/contacts/911/send', { text: 'Hello, Ravi here' })).status === 200 && got('911').at(-1) === 'Hello, Ravi here', 'the person can reply');
  id = await say('911', 'thank you');
  ok(got('911').length === 3 && !ticks.includes(id), 'the bot does not answer; unread until the chat is open');
  await call('POST', '/contacts/911/read');
  ok(ticks.includes(id), 'opening a chat that was taken over marks it read');
  await call('PATCH', '/contacts/911', { paused: false });
  await say('911', 'menu');
  ok(got('911').length === 4 && (await contact('911')).botActive, 'bot back on: it answers again');
  await say('912', 'talk to a human please');
  await conn.recordPhoneMessage({ key: { id: `ph-${run}` }, messageTimestamp: Math.floor(Date.now() / 1000) }, '912', 'Hi, calling you now');
  ok(!(await contact('912')).waiting && (await chat('912')).takenOverBy === 'phone', 'replying from the phone takes the chat out of the queue');

  console.log('[reply delay]');
  ok((await call('PUT', '/workspace', { replyDelaySec: 60 })).body.workspace.replyDelaySec === 60, 'set in the dashboard');
  const before = got('913').length;
  const d1 = await say('913', 'hello');
  const d2 = await say('913', 'is anyone there');
  await replyTimingTick(later(30));
  ok(got('913').length === before && !ticks.includes(d1), 'after 30 seconds: no answer and no blue ticks yet');
  await replyTimingTick(later(61));
  ok(got('913').length === 1 && ticks.includes(d1) && ticks.includes(d2), 'after a minute: one answer for both messages');
  await replyTimingTick(later(300));
  ok(got('913').length === 1, 'and never a second one');
  await say('914', 'hello');
  await call('PATCH', '/contacts/914', { paused: true });
  await replyTimingTick(later(61));
  ok(got('914').length === 0, 'a person who takes over during the wait is not talked over');
  await say('915', 'hello');
  await conn.recordPhoneMessage({ key: { id: `ph2-${run}` }, messageTimestamp: Math.floor(Date.now() / 1000) }, '915', 'Hi, how can I help?');
  await replyTimingTick(later(61));
  ok(got('915').length === 0, 'nor one who replies from the phone');
  await say('916', 'hello');
  await say('916', 'connect me to an agent');
  ok(got('916').length === 1 && (await contact('916')).waiting, 'asking for a person does not wait for the delay');
  await replyTimingTick(later(61));
  ok(got('916').length === 1, 'and the bot adds nothing later');

  console.log('[reply hours]');
  const today = new Date().getUTCDay();
  const off = [(today + 3) % 7];
  await set({ replyDelaySec: 0, replyHoursMode: 'during', workDays: off, workStart: '00:00', workEnd: '23:59' });
  const h1 = await say('917', 'hello');
  await replyTimingTick(later(5));
  ok(got('917').length === 0 && !ticks.includes(h1) && (await contact('917')).unread === 1, 'outside the hours the message waits, unread');
  await say('917', '', { imageMessage: {} });
  ok(got('917').length === 0, 'a photo gets no answer either');
  await say('918', 'can I speak to a human');
  ok(got('918').length === 0 && (await contact('918')).waiting, 'a request for a person still reaches the queue, without a bot message');
  await say('919', 'stop');
  ok(got('919').length === 1 && (await chat('919')).optedOut, 'STOP is honoured at any hour');
  await set({ workDays: [0, 1, 2, 3, 4, 5, 6] });
  await say('917', 'still there?');
  await replyTimingTick(later(5));
  ok(got('917').length === 1 && ticks.includes(h1), 'when the hours begin the bot answers, once, including what came in meanwhile');
  await set({ replyHoursMode: 'outside' });
  await say('920', 'hello');
  await replyTimingTick(later(5));
  ok(got('920').length === 0, '"outside working hours": silent while the team works');

  console.log('[settings are checked]');
  for (const bad of [{ replyDelaySec: 9999 }, { replyDelaySec: -1 }, { replyHoursMode: 'x' }, { workDays: [] }, { workDays: [9] }, { workStart: '25:00' }]) ok((await call('PUT', '/workspace', bad)).status === 400, `${JSON.stringify(bad)} is refused`);

  await app.close();
  await prisma.workspace.delete({ where: { id: W } });
  await prisma.$disconnect();
  console.log('\nREPLY TIMING TESTS OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
