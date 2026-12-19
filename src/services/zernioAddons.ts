import type { Workspace } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { razorpay } from './billing';
import { getSetting, setSetting } from './settings';
import { getPolicy } from './zernioBilling';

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
      break;
    case 'subscription.cancelled':
    case 'subscription.completed':
      await prisma.zernioAddon.update({ where: { id: row.id }, data: { ...base, status: 'canceled', currentPeriodEnd: end ?? row.currentPeriodEnd ?? new Date() } });
      break;
  }
}
