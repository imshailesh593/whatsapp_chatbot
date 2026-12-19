import crypto from 'crypto';

/**
 * Zernio API v2 client (https://docs.zernio.com). The API key comes from ZERNIO_API_KEY (saved in the admin panel).
 *
 * Mapping: every Wappo workspace has exactly one Zernio profile. The profile's externalId is the workspace id and the
 * profile id is kept in workspace.zernioProfileId. If that stored id is ever lost, the profile is found again by its
 * externalId, so a client is never mapped twice.
 */
const BASE = 'https://api.zernio.com/v2';

export const zernioConfigured = (): boolean => !!process.env.ZERNIO_API_KEY;

export class ZernioError extends Error {
  constructor(message: string, readonly status: number, readonly code: string = '', readonly retryable = false) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request. Writes carry an Idempotency-Key (required by v2): the same key and body replays the first answer. */
async function call<T>(method: string, path: string, body?: unknown, opts: { idempotencyKey?: string } = {}): Promise<T> {
  const key = process.env.ZERNIO_API_KEY;
  if (!key) throw new ZernioError('The Zernio API key is not set. Add it in Platform > Settings.', 0, 'not_configured');
  const write = method !== 'GET';
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(write ? { 'Idempotency-Key': opts.idempotencyKey ?? crypto.randomUUID() } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000)
    });
    const text = await res.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text.slice(0, 300) };
    }
    if (res.ok) return data as T;
    // too many requests: wait as long as Zernio asks (at most 10 s) and try once more
    if (res.status === 429 && attempt === 0) {
      await sleep(Math.min(10, Math.max(1, Number(res.headers.get('retry-after')) || 2)) * 1000);
      continue;
    }
    const e = data?.error ?? {};
    const message = typeof e === 'string' ? e : e.message || data.message || `Zernio answered ${res.status}`;
    throw new ZernioError(message, res.status, typeof e === 'object' ? e.code || '' : '', !!e.retryable);
  }
}

// ---- profiles ----
export interface ZernioProfile { id: string; name: string; externalId?: string | null; isDefault?: boolean; accountCount?: number; accountUsernames?: string[] }
export type ZernioPlatform = 'twitter' | 'instagram' | 'facebook' | 'youtube' | 'linkedin' | 'threads' | 'tiktok' | 'pinterest';
export const ZERNIO_PLATFORMS: ZernioPlatform[] = ['instagram', 'facebook', 'linkedin', 'youtube', 'tiktok', 'twitter', 'threads', 'pinterest'];

interface Page<T> { data: T[]; pagination?: { nextCursor?: string | null; hasMore?: boolean } }

/** Reads every page of a list endpoint (cursor pagination, 100 at a time) */
async function listAll<T>(path: string, max = 2000): Promise<T[]> {
  const out: T[] = [];
  let cursor = '';
  do {
    const sep = path.includes('?') ? '&' : '?';
    const page = await call<Page<T>>('GET', `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    out.push(...(page.data ?? []));
    cursor = page.pagination?.hasMore ? page.pagination.nextCursor || '' : '';
  } while (cursor && out.length < max);
  return out;
}

export const listProfiles = (withAccounts = false) => listAll<ZernioProfile>(`/profiles${withAccounts ? '?include=accounts' : ''}`);
export const getProfile = (id: string) => call<ZernioProfile>('GET', `/profiles/${encodeURIComponent(id)}`);

/** The profile that was made for this workspace, if there is one */
export async function findProfileByExternalId(workspaceId: string): Promise<ZernioProfile | null> {
  const rows = await listAll<ZernioProfile>(`/profiles?externalId=${encodeURIComponent(workspaceId)}`);
  return rows.find((p) => p.externalId === workspaceId) ?? null;
}

/** Zernio profile names are unique per team, so the short workspace id is part of the name */
export const profileNameFor = (businessName: string, workspaceId: string) => `${businessName.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Client'} (${workspaceId.slice(-6)})`;

export const createProfile = (p: { name: string; externalId?: string; description?: string }) =>
  call<ZernioProfile>('POST', '/profiles', p, { idempotencyKey: p.externalId ? `wappo-profile-${p.externalId}` : undefined });

export const deleteProfile = (id: string) => call<unknown>('DELETE', `/profiles/${encodeURIComponent(id)}`);

export type MapResult = { profileId: string; how: 'existing' | 'adopted' | 'created' | 'recreated' };

/**
 * The workspace's Zernio profile, creating or repairing the mapping as needed:
 *  - a stored id that still exists is used as it is;
 *  - a stored id that is gone (404) or a missing one is looked up by externalId, then created if none exists.
 * Safe to run twice at once: the profile is created with a fixed idempotency key and externalId, and a conflict is
 * answered by looking the profile up.
 */
export async function mapWorkspace(workspaceId: string): Promise<MapResult> {
  const { prisma } = await import('../lib/prisma');
  const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { zernioProfileId: true, businessName: true, name: true } });
  let stale = false;
  if (ws.zernioProfileId) {
    try {
      const p = await getProfile(ws.zernioProfileId);
      // a profile that belongs to a different workspace must never be shared
      if (!p.externalId || p.externalId === workspaceId) return { profileId: p.id, how: 'existing' };
      stale = true;
    } catch (e) {
      if (!(e instanceof ZernioError) || e.status !== 404) throw e;
      stale = true;
    }
  }
  let profile = await findProfileByExternalId(workspaceId);
  let how: MapResult['how'] = stale ? 'recreated' : 'adopted';
  if (!profile) {
    how = stale ? 'recreated' : 'created';
    const name = profileNameFor(ws.businessName || ws.name || 'Client', workspaceId);
    try {
      profile = await createProfile({ name, externalId: workspaceId });
    } catch (e) {
      if (!(e instanceof ZernioError) || e.status !== 409) throw e;
      // somebody else made it a moment ago (externalId), or the name is taken by another profile
      profile = await findProfileByExternalId(workspaceId);
      if (!profile) {
        profile = await createProfile({ name: `${name} ${crypto.randomBytes(2).toString('hex')}`, externalId: workspaceId });
      } else how = 'adopted';
    }
  }
  await prisma.workspace.update({ where: { id: workspaceId }, data: { zernioProfileId: profile.id } });
  return { profileId: profile.id, how };
}

/** The workspace's profile id (creating it on first use) */
export const ensureProfile = async (workspaceId: string): Promise<string> => (await mapWorkspace(workspaceId)).profileId;

// ---- connections (the user signs in to the social network) ----
export interface ZernioConnection {
  id: string;
  platform: string;
  profileId: string;
  status: 'awaiting_authorization' | 'awaiting_selection' | 'connected' | 'failed' | 'expired';
  accountIds?: string[];
  authUrl?: string;
  error?: { message?: string } | string | null;
}

export const createConnection = (platform: ZernioPlatform, profileId: string, redirectUrl?: string, brandName?: string) =>
  call<ZernioConnection>('POST', '/connections', { platform, profileId, ...(redirectUrl ? { redirectUrl } : {}), ...(brandName ? { brandName: brandName.slice(0, 60) } : {}) });
export const getConnection = (id: string) => call<ZernioConnection>('GET', `/connections/${encodeURIComponent(id)}`);

// ---- accounts ----
export interface ZernioAccount {
  id: string;
  platform: string;
  profileId?: string;
  username?: string;
  displayName?: string;
  status?: string;
  isActive?: boolean;
  isEnabled?: boolean;
  needsReconnection?: boolean;
  createdAt?: string;
}

export const listAccounts = (profileId: string) => listAll<ZernioAccount>(`/accounts?profileId=${encodeURIComponent(profileId)}`);
/** Removing an account is a background job at Zernio (202); the account disappears within moments */
export const deleteAccount = (accountId: string) => call<unknown>('DELETE', `/accounts/${encodeURIComponent(accountId)}`);

// ---- posts ----
export interface ZernioPost {
  id: string;
  status: string;
  content?: string | null;
  scheduledFor?: string | null;
  profileId?: string | null;
  createdAt?: string;
  platforms?: { platform?: string; accountId?: string; username?: string | null; status?: string; platformPostUrl?: string | null; error?: unknown }[];
  warnings?: string[];
}

export interface NewPost {
  content: string;
  mediaUrls: string[];
  destinations: { platform: string; accountId: string }[];
  profileId: string;
  /** publish at once, or at this local date and time (YYYY-MM-DDTHH:mm) in `timezone` */
  scheduledFor?: string;
  timezone?: string;
  /** makes a double click or a retry create one post, not two */
  requestId: string;
}

const mediaType = (url: string) => (/\.(mp4|mov|m4v|webm|avi|mpeg)(\?|$)/i.test(url) ? 'video' : /\.gif(\?|$)/i.test(url) ? 'gif' : 'image');

export const createPost = (p: NewPost) =>
  call<ZernioPost>(
    'POST',
    '/posts',
    {
      content: p.content,
      profileId: p.profileId,
      platforms: p.destinations,
      ...(p.mediaUrls.length ? { mediaItems: p.mediaUrls.map((url) => ({ type: mediaType(url), url })) } : {}),
      ...(p.scheduledFor ? { scheduledFor: p.scheduledFor, ...(p.timezone ? { timezone: p.timezone } : {}) } : { publishNow: true })
    },
    { idempotencyKey: `wappo-post-${p.profileId}-${p.requestId}` }
  );

export const listPosts = async (profileId: string, limit = 20) => (await call<Page<ZernioPost>>('GET', `/posts?profileId=${encodeURIComponent(profileId)}&sort=created-desc&limit=${limit}`)).data ?? [];
export const getPost = (id: string) => call<ZernioPost>('GET', `/posts/${encodeURIComponent(id)}`);
export const deletePost = (id: string) => call<unknown>('DELETE', `/posts/${encodeURIComponent(id)}`);

// ---- inbox ----
/** Replies in a conversation (Instagram or Facebook DM) */
export const sendMessage = (conversationId: string, message: string) => call<unknown>('POST', '/messages', { conversationId, message });

// ---- webhooks ----
export const ZERNIO_EVENTS = ['account.connected', 'account.disconnected', 'message.received'];

export interface ZernioWebhook { id: string; name?: string; url: string; events?: string[]; isActive?: boolean }

export const listWebhooks = () => listAll<ZernioWebhook>('/webhooks');
export const createWebhook = (w: { name: string; url: string; events: string[]; secret: string }) =>
  call<ZernioWebhook>('POST', '/webhooks', { ...w, isActive: true }, { idempotencyKey: `wappo-webhook-${crypto.createHash('sha256').update(w.url + w.secret).digest('hex').slice(0, 24)}` });
export const deleteWebhook = (id: string) => call<unknown>('DELETE', `/webhooks/${encodeURIComponent(id)}`);

/**
 * Standard Webhooks check: the signature header holds one or more "v1,<base64>" values, each an HMAC-SHA256 of
 * "{webhook-id}.{webhook-timestamp}.{raw body}". The key is the base64 part of the "whsec_..." secret (any other secret
 * is used as plain text). Events older than five minutes are refused, so a captured request cannot be replayed.
 */
export function verifyZernioSignature(rawBody: string, headers: Record<string, unknown>, secret = process.env.ZERNIO_WEBHOOK_SECRET || '', now = Date.now()): boolean {
  const id = String(headers['webhook-id'] ?? '');
  const ts = String(headers['webhook-timestamp'] ?? '');
  const sigs = String(headers['webhook-signature'] ?? '');
  if (!secret || !id || !ts || !sigs) return false;
  if (!/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const keyBytes = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8');
  const expected = crypto.createHmac('sha256', keyBytes).update(`${id}.${ts}.${rawBody}`).digest();
  return sigs.split(/\s+/).some((part) => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const got = Buffer.from(value, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

/** Signs a payload the way Zernio does (used by the tests and the "send a test" button) */
export function signZernioPayload(rawBody: string, id: string, ts: number, secret: string): string {
  const keyBytes = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8');
  return 'v1,' + crypto.createHmac('sha256', keyBytes).update(`${id}.${ts}.${rawBody}`).digest('base64');
}

export interface ZernioEvent {
  id: string;
  type: string;
  workspaceHint: { externalId?: string; profileId?: string };
  account: { id?: string; platform?: string; username?: string; displayName?: string; reason?: string; intentional?: boolean };
}

/** Reads the parts of an event Wappo uses, tolerating either envelope shape (v1 had profiles[], v2 nests data.object) */
export function parseZernioEvent(body: any): ZernioEvent {
  const obj = body?.data?.object ?? body?.data ?? body?.account ?? {};
  const acct = obj.account ?? obj;
  const profiles: any[] = Array.isArray(body?.profiles) ? body.profiles : Array.isArray(obj.profiles) ? obj.profiles : [];
  return {
    id: String(body?.id ?? ''),
    type: String(body?.type ?? body?.event ?? ''),
    workspaceHint: {
      externalId: profiles.find((p) => p?.externalId)?.externalId ?? obj.externalId ?? undefined,
      profileId: profiles[0]?.id ?? profiles[0]?._id ?? obj.profileId ?? acct.profileId ?? undefined
    },
    account: {
      id: acct.accountId ?? acct.id ?? undefined,
      platform: acct.platform,
      username: acct.username,
      displayName: acct.displayName,
      reason: obj.reason,
      intentional: obj.disconnectionType ? obj.disconnectionType === 'intentional' : undefined
    }
  };
}

/** Which Wappo workspace an event is for: by externalId first, then by the stored profile id */
export async function workspaceForEvent(ev: ZernioEvent): Promise<string | null> {
  const { prisma } = await import('../lib/prisma');
  if (ev.workspaceHint.externalId) {
    const w = await prisma.workspace.findUnique({ where: { id: ev.workspaceHint.externalId }, select: { id: true } });
    if (w) return w.id;
  }
  if (ev.workspaceHint.profileId) {
    const w = await prisma.workspace.findFirst({ where: { zernioProfileId: ev.workspaceHint.profileId }, select: { id: true } });
    if (w) return w.id;
  }
  return null;
}
