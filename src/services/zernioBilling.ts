import { getSetting, setSetting } from './settings';

/**
 * Connected social accounts are sold per account. What Zernio charges Wappo (pricing.md, checked Dec 2026) is graduated per
 * account for the whole team: the first 2 free, accounts 3-10 $6, 11-100 $3, 101+ $1 a month. Clients are limited to
 * "accounts included in the plan" plus whatever extra the operator has sold them, and the price per extra account is
 * shown to them. The operator edits all of this in the admin panel.
 */
export interface ZernioPolicy {
  /** Accounts every client may connect without paying extra */
  included: number;
  /** Price of each account beyond that, per month, in rupees and dollars (whole units) */
  priceInr: number;
  priceUsd: number;
  /** Rupees per dollar, used only to show what Zernio's dollar bill costs you */
  usdInr: number;
}

const DEFAULT_POLICY: ZernioPolicy = { included: 0, priceInr: 499, priceUsd: 7, usdInr: 88 };
const POLICY = 'zernioPolicy';
const EXTRA = 'zernioExtraAccounts';

const whole = (v: unknown, min: number, max: number, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${what} must be a whole number from ${min} to ${max}`);
  return n;
};

export const getPolicy = async (): Promise<ZernioPolicy> => ({ ...DEFAULT_POLICY, ...(await getSetting<Partial<ZernioPolicy>>(POLICY, {})) });

export async function setPolicy(p: Partial<ZernioPolicy>): Promise<ZernioPolicy> {
  const cur = await getPolicy();
  const next: ZernioPolicy = {
    included: p.included !== undefined ? whole(p.included, 0, 100, 'Included accounts') : cur.included,
    priceInr: p.priceInr !== undefined ? whole(p.priceInr, 0, 100_000, 'The rupee price') : cur.priceInr,
    priceUsd: p.priceUsd !== undefined ? whole(p.priceUsd, 0, 10_000, 'The dollar price') : cur.priceUsd,
    usdInr: p.usdInr !== undefined ? whole(p.usdInr, 50, 200, 'The exchange rate') : cur.usdInr
  };
  await setSetting(POLICY, next);
  return next;
}

export const getExtras = () => getSetting<Record<string, number>>(EXTRA, {});

export async function setExtra(workspaceId: string, extra: unknown): Promise<number> {
  const n = whole(extra, 0, 1000, 'Extra accounts');
  const all = { ...(await getExtras()) };
  if (n) all[workspaceId] = n;
  else delete all[workspaceId];
  await setSetting(EXTRA, all);
  return n;
}

/** How many accounts this client may have connected at once: the included ones, any the operator granted, and the ones they pay for */
export async function allowance(workspaceId: string): Promise<number> {
  const [policy, extras, paid] = await Promise.all([getPolicy(), getExtras(), import('./zernioAddons').then((m) => m.paidExtras(workspaceId))]);
  return policy.included + (extras[workspaceId] ?? 0) + paid;
}

/** What Zernio bills Wappo a month for this many connected accounts in total, in US dollars */
export const zernioCostUsd = (n: number): number => Math.max(0, Math.min(n, 10) - 2) * 6 + Math.max(0, Math.min(n, 100) - 10) * 3 + Math.max(0, n - 100);
