import type { FastifyInstance } from 'fastify';
import type { AppServices } from '../../types.js';
import { requireBrowserSession, selectedSpace } from '../../plugins/auth.js';
import { sendOk } from '../../plugins/responses.js';
import { accountAddress, isLinkHealthCheckEnabled, isReservedSlug, siteUpdateSchema } from '../../utils/site-settings.js';
import { requireVps } from '../../services/deployment-policy.js';
import { setAuditContext } from '../../plugins/audit.js';
import { backgroundLocation } from '../../utils/background.js';
import { spaceContext } from '../../services/space.service.js';
import { spaceSite, splashEnabled } from '../../services/space-site.service.js';
import { spaceRoutes } from './spaces.js';
import { hashPassword } from '../../utils/crypto.js';

export async function siteRoutes(app: FastifyInstance, services: AppServices) {
  await spaceRoutes(app, services);
  app.get('/api/admin/site', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const space = await selectedSpace(request, services, user);
    const site = await spaceSite(services.repo, space, user.username);
    return sendOk(reply, publicAdminSite(site, services));
  });

  app.put('/api/admin/site', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const input = siteUpdateSchema.parse(request.body);
    if (isLinkHealthCheckEnabled(input.settings)) requireVps(services, 'link health checks');
    const space = await selectedSpace(request, services, user);
    const current = await spaceSite(services.repo, space, user.username);
    const before = siteAuditSnapshot(current);
    const { guestAccessPassword, settings, splashEnabled: splash, ...siteInput } = input;
    if (splash === false && (siteInput.guestAccessEnabled ?? current.guestAccessEnabled)) {
      throw Object.assign(new Error('Disable password protection before turning off the splash screen'), { statusCode: 400 });
    }
    if (siteInput.slug !== undefined && siteInput.slug !== current.slug) {
      if (space.ordinal !== 1 || space.visibility !== 'legacy') throw Object.assign(new Error('This site address is fixed'), { statusCode: 409 });
      if (isReservedSlug(siteInput.slug)) throw Object.assign(new Error('This site address is reserved'), { statusCode: 409 });
      accountAddress.parse(siteInput.slug);
    }
    const guestAccessPasswordHash = guestAccessPassword
      ? await hashPassword(guestAccessPassword)
      : current.guestAccessPasswordHash;
    if (siteInput.guestAccessEnabled && !guestAccessPasswordHash) {
      throw Object.assign(new Error('Set a guest access password before enabling protection'), { statusCode: 400 });
    }
    const changes = {
      ...siteInput,
      ...(settings || splash !== undefined ? {
        settings: {
          ...mergeSiteSettings(current.settings, settings ?? {}),
          ...(splash !== undefined ? { guestSplashEnabled: splash } : {}),
        },
      } : {}),
      ...(guestAccessPassword ? { guestAccessPasswordHash } : {}),
    };
    const updated = space.ordinal === 1
      ? await services.repo.updateSite(user.id, changes, spaceContext(space))
      : await spaceSite(services.repo, await services.repo.updateSpaceAppearance(spaceContext(space), changes), user.username);
    setAuditContext(request, {
      action: 'update',
      resourceType: 'site',
      resourceId: updated.id,
      resourceLabel: updated.name,
      details: { before, after: siteAuditSnapshot(updated) },
    });
    return sendOk(reply, publicAdminSite(updated, services));
  });
}

/** Written only by dedicated controls, so a stale settings snapshot cannot roll them back. */
const SERVER_OWNED_SETTINGS = ['nodeskPlanner', 'nodeskWorkbench', 'guestSplashEnabled'];

/**
 * Settings are patched key by key: keys the request leaves out keep their stored value, and the
 * server-owned keys always keep theirs.
 */
function mergeSiteSettings(current: Record<string, unknown> | undefined, input: Record<string, unknown>) {
  const patch = { ...input };
  for (const key of SERVER_OWNED_SETTINGS) delete patch[key];
  return { ...(current || {}), ...patch };
}

function publicAdminSite(site: NonNullable<Awaited<ReturnType<AppServices['repo']['getSite']>>>, services: AppServices) {
  const { guestAccessPasswordHash, ...publicSite } = site;
  if (services.deploymentTarget === 'cloudflare') {
    publicSite.settings = { ...site.settings, linkHealthCheck: { enabled: false } };
  }
  return { ...publicSite, splashEnabled: splashEnabled(site), backgroundImage: backgroundLocation(site.backgroundImage), guestAccessPasswordSet: Boolean(guestAccessPasswordHash) };
}

function siteAuditSnapshot(site: Awaited<ReturnType<AppServices['repo']['getSite']>> & {}) {
  return {
    id: site.id,
    name: site.name,
    description: site.description,
    slug: site.slug,
    backgroundImage: site.backgroundImage || null,
    backgroundColor: site.backgroundColor,
    fontColor: site.fontColor,
    searchUrlTemplate: site.searchUrlTemplate,
    localSearchFirst: site.localSearchFirst,
    splashEnabled: splashEnabled(site),
    guestAccessEnabled: site.guestAccessEnabled,
    guestAccessPasswordSet: Boolean(site.guestAccessPasswordHash),
    settings: Object.fromEntries(Object.entries(site.settings).filter(([key]) => !SERVER_OWNED_SETTINGS.includes(key))),
  };
}
