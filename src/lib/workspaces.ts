import { prisma } from './prisma';
import { hashPassword } from './auth';
import { DEFAULT_STAGES } from '../services/pipeline';

export const DEFAULT_WORKSPACE_ID = 'default-workspace';

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'business';

/** Creates a tenant and its first (owner) user. The bot stays paused until the owner goes live. */
export async function createWorkspaceWithOwner(opts: { businessName: string; email: string; password: string; phone?: string; referredById?: string | null }) {
  const base = slugify(opts.businessName);
  let slug = base;
  for (let n = 2; await prisma.workspace.findUnique({ where: { slug } }); n++) slug = `${base}-${n}`;
  const passwordHash = await hashPassword(opts.password);
  const created = await prisma.workspace.create({
    data: {
      slug,
      name: opts.businessName,
      businessName: opts.businessName,
      botEnabled: false,
      stages: { create: DEFAULT_STAGES.map((s, position) => ({ ...s, position })) },
      referredById: opts.referredById ?? null,
      adminUsers: { create: { email: opts.email, passwordHash, phone: opts.phone ?? '', role: 'owner' } }
    },
    include: { adminUsers: true }
  });
  // Zernio profiles are unlimited and free, so every new client gets theirs straight away (best effort: connecting later repairs it)
  if (process.env.ZERNIO_API_KEY) {
    void import('../services/zernio').then((z) => z.mapWorkspace(created.id)).catch((e) => console.warn('[zernio] could not map new client:', (e as Error).message));
  }
  return created;
}
