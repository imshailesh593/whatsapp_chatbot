import Fastify from 'fastify';
import dotenv from 'dotenv';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { qrPageHtml } from './qrPage';
import { startWhatsApp, waFor, waSummary } from './services/whatsapp';
import { prisma } from './lib/prisma';
import { registerAdmin } from './admin';
import { registerSso } from './sso';
import { registerHubFeed } from './hubFeed';
import { DEFAULT_WORKSPACE_ID } from './lib/workspaces';
import { startBroadcastWorker } from './services/broadcast';
import { startWebhookWorker } from './services/integrations';
import { startMediaSweep } from './services/mediaStore';
import { startFollowUpWorker } from './services/crm';
import { startAppointmentWorker } from './services/calendar';
import { startRenewalWorker } from './services/billing';
import { startCustomerFollowUps } from './services/followups';
import { startAccountLimitChecks } from './services/zernioAddons';
import { startReplyTiming } from './services/replyTiming';
import { registerPublicApi } from './publicApi';
import { registerSite } from './site';
import { loadRuntimeConfig } from './services/runtimeConfig';
import { loadPlanOverrides } from './services/planConfig';

dotenv.config();

const app = Fastify({ logger: true });

const qrDataUrl = async (workspaceId: string) => {
  const c = waFor(workspaceId);
  return c.status === 'qr' && c.qr ? QRCode.toDataURL(c.qr, { width: 360, margin: 1 }) : null;
};

registerAdmin(app, { getQr: qrDataUrl });
registerSso(app);
registerHubFeed(app);
registerPublicApi(app);
registerSite(app);

app.get('/health', async () => ({ ok: true, whatsapp: waFor(DEFAULT_WORKSPACE_ID).status, connections: waSummary() }));

// Operator shortcut for the default workspace on a headless server: /qr?token=<ADMIN_TOKEN>. Disabled unless ADMIN_TOKEN is set.
// Customers link their own number from inside the dashboard.
const tokenOk = (given: unknown) => {
  const t = process.env.ADMIN_TOKEN ?? '';
  const x = Buffer.from(String(given ?? '')), y = Buffer.from(t);
  return !!t && x.length === y.length && crypto.timingSafeEqual(x, y);
};

app.get('/qr', async (_req, reply) => {
  if (!process.env.ADMIN_TOKEN) return reply.status(404).send();
  const ws = await prisma.workspace.findUnique({ where: { id: DEFAULT_WORKSPACE_ID }, select: { businessName: true } });
  // The page itself is static; the token is checked on every /qr/status poll
  return reply
    .header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer')
    .type('text/html; charset=utf-8')
    .send(qrPageHtml(ws?.businessName ?? 'WhatsApp'));
});

app.get('/qr/status', async (req, reply) => {
  if (!process.env.ADMIN_TOKEN) return reply.status(404).send();
  if (!tokenOk((req.query as Record<string, string>).token)) return reply.status(401).send({ error: 'unauthorized' });
  return reply.header('Cache-Control', 'no-store').send({ status: waFor(DEFAULT_WORKSPACE_ID).status, qr: await qrDataUrl(DEFAULT_WORKSPACE_ID) });
});

const broadcasts = startBroadcastWorker();
const webhooks = startWebhookWorker();
const followUps = startFollowUpWorker();
const appointments = startAppointmentWorker();
const renewals = startRenewalWorker();
const customerFollowUps = startCustomerFollowUps();
const accountLimitChecks = startAccountLimitChecks();
const replyTiming = startReplyTiming();
const mediaSweep = startMediaSweep();
let client: { stop(): Promise<void> } | null = null;
startWhatsApp()
  .then((c) => (client = c))
  .catch((err) => console.error('WhatsApp start failed:', err));

const shutdown = async () => {
  broadcasts.stop();
  webhooks.stop();
  followUps.stop();
  appointments.stop();
  customerFollowUps.stop();
  accountLimitChecks.stop();
  replyTiming.stop();
  mediaSweep.stop();
  renewals.stop();
  await app.close();
  await client?.stop();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Keys and plan changes saved in the admin panel are applied before the first request
loadRuntimeConfig()
  .then(loadPlanOverrides)
  .catch((err) => console.error('[config] could not load saved settings:', err))
  .then(() =>
    app.listen({ port: Number(process.env.PORT) || 3000, host: process.env.HOST || '0.0.0.0' })
  )
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
