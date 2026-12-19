import type { Workspace } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { razorpay } from './billing';
import { getSetting, setSetting } from './settings';
import { getPolicy } from './zernioBilling';
import { mailOwner } from './billingMail';
import * as zernio from './zernio';

/**
 * Extra connected social accounts, paid for automatically through Razorpay.
 * Each purchase is one Razorpay subscription whose quantity is the number of accounts (price per account per month).
 * The webhook switches it on when the first payment goes through and keeps it in step with every renewal, failure and
 * cancellation. What a business may connect is its included accounts + what the operator granted + what it pays for here.
 */
const GRACE_DAYS = 3;
const PLAN_STORE = 'zernioAddonPlan';
export const MAX_ADDON_QUANTITY = 50;

const razorpayReady = () => !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_KEY_SECRET && !!process.env.RAZORPAY_WEBHOOK_SECRET;
export const addonsAvailable = () => razorpayReady();

/** The Razorpay plan for "one extra account" at the current price. A new price gets a new plan; old subscribers keep theirs. */
async function addonPlanId(priceInr: number): Promise<string> {
  const saved = await getSetting<{ priceInr?: number; planId?: string }>(PLAN_STORE, {});
  if (saved.planId && saved.priceInr === priceInr) return saved.planId;
  const plan = await razorpay<{ id: string }>('/plans', {
    period: 'monthly',
    interval: 1,
    item: { name: 'Extra social account', amount: priceInr * 100, currency: 'INR', description: 'One extra connected social account, per month' }
  });
  await setSetting(PLAN_STORE, { priceInr, planId: plan.id });
  return plan.id;
}

/** Buy `quantity` more accounts: returns the Razorpay page where the owner approves the monthly payment */
export async function startAddon(ws: Pick<Workspace, 'id' | 'plan'>, quantity: number): Promise<{ url: string }> {
  if (!razorpayReady()) throw new Error('Payments are not set up yet. Please contact support.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ADDON_QUANTITY) throw new Error(`Choose between 1 and ${MAX_ADDON_QUANTITY} accounts`);
  const { priceInr } = await getPolicy();
  if (priceInr < 1) throw new Error('Extra accounts are not on sale right now. Please contact support.');
  // two purchases waiting for payment at once would only confuse the owner
  const open = await prisma.zernioAddon.findFirst({ where: { workspaceId: ws.id, status: 'pending', createdAt: { gt: new Date(Date.now() - 3 * 3_600_000) } } });
  if (open) {
    await razorpay(`/subscriptions/${open.subscriptionId}/cancel`, { cancel_at_cycle_end: 0 }).catch(() => undefined);
    await prisma.zernioAddon.update({ where: { id: open.id }, data: { status: 'canceled' } });
  }
  const planId = await addonPlanId(priceInr);
  const sub = await razorpay<{ id: string; short_url: string }>('/subscriptions', {
    plan_id: planId,
    quantity,
    total_count: 120,
    customer_notify: 1,
    notes: { kind: 'zernio_addon', workspaceId: ws.id, quantity: String(quantity) }
  });
  await prisma.zernioAddon.create({ data: { workspaceId: ws.id, subscriptionId: sub.id, quantity, priceInr } });
  return { url: sub.short_url };
}

/** Stop renewing a purchase. The accounts stay usable until the month already paid for ends. */
export async function cancelAddon(workspaceId: string, id: string): Promise<void> {
  const row = await prisma.zernioAddon.findFirst({ where: { id, workspaceId } });
  if (!row) throw new Error('Not found');
  if (row.status === 'pending') {
    await razorpay(`/subscriptions/${row.subscriptionId}/cancel`, { cancel_at_cycle_end: 0 }).catch(() => undefined);
    await prisma.zernioAddon.update({ where: { id }, data: { status: 'canceled' } });
    return;
  }
  await razorpay(`/subscriptions/${row.subscriptionId}/cancel`, { cancel_at_cycle_end: 1 });
  await prisma.zernioAddon.update({ where: { id }, data: { cancelAtPeriodEnd: true } });
}

export const covered = (r: { status: string; currentPeriodEnd: Date | null }, now: number) => {
  if (r.status === 'pending' || !r.currentPeriodEnd) return false;
  const end = r.currentPeriodEnd.getTime();
  // a cancelled purchase runs to the end of what was paid; a late renewal gets a few days' grace
  return r.status === 'canceled' ? end > now : end + GRACE_DAYS * 86_400_000 > now;
};

/** Accounts the business is currently paying for */
export async function paidExtras(workspaceId: string, now = Date.now()): Promise<number> {
  const rows = await prisma.zernioAddon.findMany({ where: { workspaceId, status: { not: 'pending' } } });
  return rows.filter((r) => covered(r, now)).reduce((n, r) => n + r.quantity, 0);
}

export async function listAddons(workspaceId: string) {
  const rows = await prisma.zernioAddon.findMany({ where: { workspaceId, status: { not: 'pending' } }, orderBy: { createdAt: 'desc' } });
  const now = Date.now();
  return rows
    .filter((r) => covered(r, now) || r.status === 'active')
    .map((r) => ({ id: r.id, quantity: r.quantity, priceInr: r.priceInr, status: r.status, renews: r.currentPeriodEnd?.toISOString() ?? null, cancelAtPeriodEnd: r.cancelAtPeriodEnd || r.status === 'canceled' }));
}

/** Razorpay subscription events for an add-on purchase (already signature-checked and de-duplicated) */
export async function handleAddonEvent(event: any): Promise<void> {
  const sub = event.payload?.subscription?.entity;
  if (!sub?.id) return;
  const row = await prisma.zernioAddon.findUnique({ where: { subscriptionId: String(sub.id) } });
  if (!row) return;
  const end = sub.current_end ? new Date(Number(sub.current_end) * 1000) : undefined;
  const qty = Number(sub.quantity);
  const base = { ...(Number.isInteger(qty) && qty > 0 ? { quantity: qty } : {}), ...(end ? { currentPeriodEnd: end } : {}) };
  switch (event.event) {
    case 'subscription.activated':
    case 'subscription.charged':
    case 'subscription.resumed':
      await prisma.zernioAddon.update({ where: { id: row.id }, data: { ...base, status: 'active' } });
      break;
    case 'subscription.pending':
    case 'subscription.halted':
      await prisma.zernioAddon.update({ where: { id: row.id }, data: { status: 'past_due' } });
      void mailOwner(row.workspaceId, 'Action needed: your extra accounts payment did not go through', `We could not collect the monthly payment for your ${row.quantity} extra social account${row.quantity === 1 ? '' : 's'}. They keep working for ${GRACE_DAYS} days. Please check your UPI AutoPay or card, then the payment is retried. If it does not go through, the extra accounts are disconnected.`);
      break;
    case 'subscription.cancelled':
    case 'subscription.completed':
      await prisma.zernioAddon.update({ where: { id: row.id }, data: { ...base, status: 'canceled', currentPeriodEnd: end ?? row.currentPeriodEnd ?? new Date() } });
      break;
  }
}

// ---------- keeping connected accounts within what is paid for ----------
const OVER_STORE = 'zernioOverLimit';
const OVER_GRACE_DAYS = 3;

/**
 * One pass over every business: warn the owner when they have more accounts connected than they pay for, and after
 * OVER_GRACE_DAYS in that state disconnect the newest accounts until they are back within the limit.
 * Returns what it did, for the log and the tests.
 */
export async function enforceAccountLimits(now = Date.now()): Promise<{ warned: string[]; disconnected: string[] }> {
  const out = { warned: [] as string[], disconnected: [] as string[] };
  if (!zernio.zernioConfigured()) return out;
  const { allowance } = await import('./zernioBilling');
  const since = { ...(await getSetting<Record<string, string>>(OVER_STORE, {})) };
  const rows = await prisma.workspace.findMany({ where: { zernioProfileId: { not: '' }, plan: { not: 'internal' } }, select: { id: true, zernioProfileId: true } });
  let changed = false;
  for (const w of rows) {
    try {
      const accounts = await zernio.listAccounts(w.zernioProfileId);
      const allowed = await allowance(w.id);
      if (accounts.length <= allowed) {
        if (since[w.id]) { delete since[w.id]; changed = true; }
        continue;
      }
      const first = since[w.id] ? new Date(since[w.id]).getTime() : now;
      if (!since[w.id]) {
        since[w.id] = new Date(now).toISOString();
        changed = true;
        out.warned.push(w.id);
        void mailOwner(w.id, 'You have more social accounts connected than your plan covers', `You have ${accounts.length} social accounts connected but your plan covers ${allowed}. Please add accounts under Settings, Social, or disconnect the ones you do not need. If this is not fixed within ${OVER_GRACE_DAYS} days we will disconnect the newest ${accounts.length - allowed}.`);
        continue;
      }
      if (now - first < OVER_GRACE_DAYS * 86_400_000) continue;
      const extra = [...accounts].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))).slice(0, accounts.length - allowed);
      for (const a of extra) {
        await zernio.deleteAccount(a.id);
        out.disconnected.push(a.id);
        await prisma.auditLog.create({ data: { actor: 'system', action: 'zernio.over-limit-disconnect', workspaceId: w.id, detail: `${a.platform} ${a.displayName || a.username || a.id}`.slice(0, 300) } }).catch(() => undefined);
      }
      void mailOwner(w.id, 'We disconnected some of your social accounts', `Your plan covers ${allowed} connected social accounts and you had ${accounts.length}, so we disconnected the newest ${extra.length}: ${extra.map((a) => a.displayName || a.username || a.platform).join(', ')}. You can add accounts any time under Settings, Social, and connect them again.`);
      delete since[w.id];
      changed = true;
    } catch (e) {
      console.error('[zernio limits]', w.id, (e as Error).message);
      if (e instanceof zernio.ZernioError && [401, 403].includes(e.status)) break;
    }
  }
  if (changed) await setSetting(OVER_STORE, since);
  return out;
}

export function startAccountLimitChecks(): { stop(): void } {
  const run = () => enforceAccountLimits().catch((e) => console.error('[zernio limits] pass failed:', e));
  const first = setTimeout(run, 5 * 60_000);
  const t = setInterval(run, 6 * 3_600_000);
  return { stop: () => { clearTimeout(first); clearInterval(t); } };
}
