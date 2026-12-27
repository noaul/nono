import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseSpaceId, requireBrowserSession } from '../../plugins/auth.js';
import { setAuditContext } from '../../plugins/audit.js';
import { ownerShortPaths, spaceSite, splashEnabled } from '../../services/space-site.service.js';
import { isLinkHealthCheckEnabled } from '../../utils/site-settings.js';
import { sendOk } from '../../plugins/responses.js';
import type { SpaceRecord } from '../../services/space.service.js';
import type { AppServices } from '../../types.js';

const name = z.string().trim().min(1).max(120);
const createSchema = z.object({
  name,
  slug: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{0,39}$/).optional(),
}).strict();

const patchSchema = z.object({
  name: name.optional(),
  visibility: z.enum(['private', 'public']).optional(),
  listed: z.boolean().optional(),
  archived: z.boolean().optional(),
  makeDefault: z.boolean().optional(),
  makeHome: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  isHome: z.boolean().optional(),
}).strict();

export async function spaceRoutes(app: FastifyInstance, services: AppServices) {
  app.get('/api/admin/spaces', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const spaces = await services.repo.listSpaces(user.id);
    const paths = await ownerShortPaths(services.repo, Boolean(user.isOwner), spaces);
    const items = await Promise.all(spaces.map(async (space) => {
      if (services.deploymentTarget === 'cloudflare') return publicSpace(space, paths.get(space.id));
      const site = await spaceSite(services.repo, space, user.username);
      return publicSpace(space, paths.get(space.id), isLinkHealthCheckEnabled(site.settings));
    }));
    return sendOk(reply.header('cache-control', 'private, no-store'), {
      items,
      defaultSpaceId: spaces.find((space) => space.isDefault)?.id ?? null,
    });
  });

  app.get('/api/admin/spaces/access', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const active = (await services.repo.listSpaces(user.id)).filter(space => !space.archivedAt);
    const paths = await ownerShortPaths(services.repo, Boolean(user.isOwner), active);
    // Only the original space needs a Site query. Other spaces already include their own settings.
    const items = await Promise.all(active.map(async space => {
      const site = await spaceSite(services.repo, space, user.username);
      return {
        ...publicSpace(space, paths.get(space.id)), splashEnabled: splashEnabled(site),
        guestAccessEnabled: Boolean(site.guestAccessEnabled), guestAccessPasswordSet: Boolean(site.guestAccessPasswordHash),
      };
    }));
    return sendOk(reply.header('cache-control', 'private, no-store'), { items });
  });

  app.post('/api/admin/spaces', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const space = await services.repo.createSpace(user.id, createSchema.parse(request.body));
    setAuditContext(request, { action: 'create', resourceType: 'space', resourceId: space.id, hideResourceContent: true, details: {} });
    const paths = await ownerShortPaths(services.repo, Boolean(user.isOwner), [space]);
    return sendOk(reply, publicSpace(space, paths.get(space.id)));
  });

  app.patch('/api/admin/spaces/:id', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const { id } = request.params as { id: string };
    const { isDefault, isHome, ...patch } = patchSchema.parse(request.body);
    const space = await services.repo.updateSpace({ userId: user.id, spaceId: parseSpaceId(id) }, {
      ...patch,
      makeDefault: patch.makeDefault ?? isDefault,
      makeHome: patch.makeHome ?? isHome,
    });
    setAuditContext(request, { action: 'update', resourceType: 'space', resourceId: space.id, hideResourceContent: true,
      details: { visibility: space.visibility, listed: space.listed, isDefault: space.isDefault, isHome: space.isHome, archived: Boolean(space.archivedAt) } });
    const paths = await ownerShortPaths(services.repo, Boolean(user.isOwner), [space]);
    if (services.deploymentTarget === 'cloudflare') return sendOk(reply, publicSpace(space, paths.get(space.id)));
    const site = await spaceSite(services.repo, space, user.username);
    return sendOk(reply, publicSpace(space, paths.get(space.id), isLinkHealthCheckEnabled(site.settings)));
  });
}

export function publicSpace(space: SpaceRecord, shortPath?: string, linkHealthCheckEnabled = false) {
  const { id, name, slug, visibility, listed, isDefault, isHome, archivedAt, createdAt, updatedAt } = space;
  return { id, name, slug, shortPath, visibility, listed, isDefault, isHome, archived: Boolean(archivedAt), archivedAt, createdAt, updatedAt, linkHealthCheckEnabled };
}
