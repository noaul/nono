import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppServices } from '../types.js';
import { sendOk } from '../plugins/responses.js';
import { resolveUser } from '../plugins/auth.js';
import { createNavigationAccessToken, verifyNavigationAccessToken, verifyPassword } from '../utils/crypto.js';
import type { FolderRecord, LinkRecord, SiteRecord } from '../services/repository.js';
import { currentSessionId } from '../services/session.service.js';
import { BING_BACKGROUND, backgroundLocation, dailyBingImageUrl } from '../utils/background.js';
import { numericParam } from '../utils/route-params.js';

const NAVIGATION_ACCESS_COOKIE = 'nono_navigation_access';
const MAX_BACKGROUND_BYTES = 12 * 1024 * 1024;
const BACKGROUND_FETCH_TIMEOUT_MS = 12_000;
const BACKGROUND_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_BACKGROUND_CACHE_ENTRIES = 16;

type BackgroundCacheEntry = {
  body: Buffer;
  contentType: string;
  expiresAt: number;
};

export async function navigationRoutes(app: FastifyInstance, services: AppServices) {
  const backgroundCache = new Map<string, BackgroundCacheEntry>();

  const backgroundConfig = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  app.get(BING_BACKGROUND, backgroundConfig, async (_request, reply) => serveBackground(BING_BACKGROUND, reply));
  app.get('/api/navigation/:username/background', backgroundConfig, async (request, reply) => {
    const site = await findNavigationSite(services, (request.params as any).username);
    if (!site) throw Object.assign(new Error('Navigation not found'), { statusCode: 404 });
    const source = backgroundLocation(site.backgroundImage);
    if (!source) throw Object.assign(new Error('Background image not configured'), { statusCode: 404 });
    return serveBackground(source, reply);
  });

  async function serveBackground(source: string, reply: FastifyReply) {
    const cached = backgroundCache.get(source);
    if (cached && cached.expiresAt > Date.now()) {
      backgroundCache.delete(source);
      backgroundCache.set(source, cached);
      return sendBackground(reply, cached);
    }

    try {
      const url = source === BING_BACKGROUND ? await dailyBingImageUrl(services.publicFetcher!) : source;
      const response = await services.publicFetcher!(url, {
        headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8,*/*;q=0.1' },
        maxBytes: MAX_BACKGROUND_BYTES,
        timeoutMs: BACKGROUND_FETCH_TIMEOUT_MS,
      });
      const declaredLength = Number(headerValue(response.headers['content-length']) || 0);
      const contentType = detectBackgroundType(response.body);
      if (
        response.statusCode < 200
        || response.statusCode >= 300
        || declaredLength > MAX_BACKGROUND_BYTES
        || !response.body.length
        || response.body.length > MAX_BACKGROUND_BYTES
        || !contentType
      ) {
        throw new Error('Invalid background response');
      }
      backgroundCache.delete(source);
      if (backgroundCache.size >= MAX_BACKGROUND_CACHE_ENTRIES) {
        const oldest = backgroundCache.keys().next().value;
        if (oldest !== undefined) backgroundCache.delete(oldest);
      }
      const entry = { body: response.body, contentType, expiresAt: Date.now() + BACKGROUND_CACHE_TTL_MS };
      backgroundCache.set(source, entry);
      return sendBackground(reply, entry);
    } catch {
      // Keep yesterday's verified daily image through a temporary upstream outage.
      if (source === BING_BACKGROUND && cached && Date.now() - cached.expiresAt < 86_400_000) {
        return sendBackground(reply, cached);
      }
      return reply.status(502).send({ code: 502, data: null, message: 'Background image unavailable' });
    }
  }

  app.get('/api/navigation/:username', async (request, reply) => {
    const username = (request.params as any).username;
    const site = await findNavigationSite(services, username);
    if (!site) throw Object.assign(new Error('Navigation not found'), { statusCode: 404 });
    const access = await navigationAccess(request, site, services);
    if (!access.unlocked) {
      return sendOk(reply, { site: publicSite(site), folders: [], access });
    }
    const folders = await services.repo.listFolders(site.userId);
    const links = await services.repo.listLinks(site.userId);
    const q = String((request.query as any).q || '').toLowerCase();
    const visibleLinks = q ? links.filter((link) => `${link.name} ${link.description || ''} ${link.url}`.toLowerCase().includes(q)) : links;
    const linksByFolder = groupLinksByFolder(visibleLinks);
    const lockedBy = folderLocks(folders);
    return sendOk(reply, {
      site: publicSite(site),
      folders: folders.map((folder) => publicFolder(folder, linksByFolder.get(folder.id) || [], lockedBy)),
      access,
    });
  });

  app.post('/api/navigation/:username/links/:id/click', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const site = await findNavigationSite(services, (request.params as any).username);
    if (!site) throw Object.assign(new Error('Navigation not found'), { statusCode: 404 });
    const access = await navigationAccess(request, site, services);
    if (!access.unlocked) throw Object.assign(new Error('Navigation access required'), { statusCode: 403 });
    // Links behind a folder password answer exactly like missing ones, so their ids cannot be probed.
    const link = await services.repo.getLink(site.userId, numericParam(request));
    if (!link || folderLocks(await services.repo.listFolders(site.userId)).has(link.folderId)) {
      throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    }
    const recorded = await services.repo.recordLinkClick(site.userId, link.id);
    if (!recorded) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    return reply.status(204).send();
  });

  app.post('/api/navigation/:username/unlock', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const site = await findNavigationSite(services, (request.params as any).username);
    if (!site) throw Object.assign(new Error('Navigation not found'), { statusCode: 404 });
    if (!site.guestAccessEnabled) return sendOk(reply, { unlocked: true });
    if (!site.guestAccessPasswordHash) {
      throw Object.assign(new Error('Guest access password is not configured'), { statusCode: 503 });
    }
    const unlocked = await verifyPassword(String((request.body as any)?.password || ''), site.guestAccessPasswordHash);
    if (!unlocked) return sendOk(reply, { unlocked: false });
    reply.setCookie(
      NAVIGATION_ACCESS_COOKIE,
      createNavigationAccessToken(site.id, site.guestAccessPasswordHash, services.sessionSecret),
      {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 60 * 60 * 12,
      },
    );
    return sendOk(reply, { unlocked: true });
  });

  app.get('/api/v1/allsiteandlinks/:username', async (request, reply) => {
    const username = (request.params as any).username;
    const site = await services.repo.getSiteBySlug(username);
    if (!site) throw Object.assign(new Error('user not found'), { statusCode: 404 });
    const access = await navigationAccess(request, site, services);
    if (!access.unlocked) {
      return reply.send({
        code: 0,
        data: {
          site_info: legacyPublicSite(site),
          folder_with_links: [],
          target: { id: site.user.id, name: site.user.username },
          me: null,
          access,
        },
        message: '',
      });
    }
    const folders = await services.repo.listFolders(site.userId);
    const linksByFolder = groupLinksByFolder(await services.repo.listLinks(site.userId));
    const lockedBy = folderLocks(folders);
    return reply.send({
      code: 0,
      data: {
        site_info: legacyPublicSite(site),
        folder_with_links: folders.map((folder) => publicFolder(folder, linksByFolder.get(folder.id) || [], lockedBy)),
        target: { id: site.user.id, name: site.user.username },
        me: null,
        access,
      },
      message: '',
    });
  });

  // Same budget as the site unlock: folder passwords must not be guessable at the global rate.
  app.post('/api/navigation/:username/folder/:id/verify', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const site = await findNavigationSite(services, (request.params as any).username);
    if (!site) throw Object.assign(new Error('Navigation not found'), { statusCode: 404 });
    const access = await navigationAccess(request, site, services);
    if (!access.unlocked) throw Object.assign(new Error('Navigation access required'), { statusCode: 403 });
    const folders = await services.repo.listFolders(site.userId);
    const folder = folders.find((item) => item.id === numericParam(request));
    if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    // A sub-folder of a locked folder is unlocked with the password of the folder that locks it.
    const lockedBy = folderLocks(folders);
    const lock = lockedBy.get(folder.id);
    if (!lock?.passwordHash) return sendOk(reply, { verified: true, links: [], subtree: {} });
    const ok = await verifyPassword(String((request.body as any)?.password || ''), lock.passwordHash);
    if (!ok) return sendOk(reply, { verified: false, links: [], subtree: {} });
    // Only the folders this password opens are loaded, never the whole link table.
    const opened = folders.filter((item) => lockedBy.get(item.id)?.id === lock.id);
    const subtree: Record<number, ReturnType<typeof publicLink>[]> = {};
    for (const item of opened) {
      subtree[item.id] = (await services.repo.listFolderLinks(site.userId, item.id)).map(publicLink);
    }
    return sendOk(reply, { verified: true, links: subtree[folder.id] || [], subtree });
  });
}

async function findNavigationSite(services: AppServices, slug: string) {
  const exactSite = await services.repo.getSiteBySlug(slug);
  // `/admin` is the homepage: only an administrator's own site may answer it, never a member who
  // registered or renamed their site to "admin".
  if (slug !== 'admin' || exactSite?.user.role === 'admin') return exactSite;

  const users = await services.repo.listUsers();
  const admin = users.find((user) => user.role === 'admin');
  return admin ? services.repo.getSite(admin.id) : null;
}

function publicSite(site: SiteRecord) {
  return {
    id: site.id,
    userId: site.userId,
    name: site.name,
    description: site.description,
    slug: site.slug,
    backgroundImage: backgroundLocation(site.backgroundImage) || null,
    backgroundColor: site.backgroundColor,
    fontColor: site.fontColor,
    searchUrlTemplate: site.searchUrlTemplate,
    localSearchFirst: site.localSearchFirst,
    settings: publicSettings(site.settings),
    createdAt: site.createdAt,
    updatedAt: site.updatedAt,
  };
}

/** The NoDesk planner holds private tasks and events; it is only served by the admin planner API. */
function publicSettings(settings: SiteRecord['settings']) {
  const { nodeskPlanner: _planner, ...visible } = settings || {};
  return visible;
}

/**
 * Maps every folder that sits behind a folder password to the nearest folder (itself or an
 * ancestor) holding that password. Folders missing from the map are not locked.
 */
export function folderLocks(folders: FolderRecord[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const lockedBy = new Map<number, FolderRecord>();
  for (const folder of folders) {
    const seen = new Set<number>();
    for (let current: FolderRecord | undefined = folder; current && !seen.has(current.id); current = current.parentId ? byId.get(current.parentId) : undefined) {
      seen.add(current.id);
      if (current.passwordHash) {
        lockedBy.set(folder.id, current);
        break;
      }
    }
  }
  return lockedBy;
}

function groupLinksByFolder(links: LinkRecord[]) {
  const linksByFolder = new Map<number, LinkRecord[]>();
  for (const link of links) {
    const folderLinks = linksByFolder.get(link.folderId);
    if (folderLinks) folderLinks.push(link);
    else linksByFolder.set(link.folderId, [link]);
  }
  return linksByFolder;
}

function publicFolder(folder: FolderRecord, links: LinkRecord[], lockedBy: Map<number, FolderRecord>) {
  const lock = lockedBy.get(folder.id);
  const locked = Boolean(lock);
  return {
    id: folder.id,
    userId: folder.userId,
    parentId: folder.parentId || null,
    name: folder.name,
    icon: folder.icon || null,
    description: folder.description || null,
    sortOrder: folder.sortOrder,
    passwordHint: (lock || folder).passwordHint || null,
    createdAt: folder.createdAt,
    updatedAt: folder.updatedAt,
    locked,
    links: locked ? [] : links.map(publicLink),
  };
}

async function navigationAccess(request: Parameters<typeof resolveUser>[0], site: SiteRecord, services: AppServices) {
  if (!site.guestAccessEnabled) return { required: false, unlocked: true };
  const user = await resolveUser(request, services);
  if (user?.id === site.userId && currentSessionId(request)) return { required: true, unlocked: true };
  const token = (request.cookies as Record<string, string> | undefined)?.[NAVIGATION_ACCESS_COOKIE];
  return {
    required: true,
    unlocked: Boolean(site.guestAccessPasswordHash && verifyNavigationAccessToken(token, site.id, site.guestAccessPasswordHash, services.sessionSecret)),
  };
}

function legacyPublicSite(site: SiteRecord) {
  return {
    name: site.name,
    info: site.description,
    bg: backgroundLocation(site.backgroundImage),
    bg_color: site.backgroundColor,
    font_color: site.fontColor,
    search_engine: 'google',
    search_url_template: site.searchUrlTemplate,
    local_search_first: site.localSearchFirst,
  };
}

function publicLink(link: LinkRecord) {
  return {
    id: link.id,
    folderId: link.folderId,
    name: link.name,
    url: link.url,
    icon: link.icon ?? null,
    description: link.description ?? null,
    sortOrder: link.sortOrder,
    clickCount: link.clickCount || 0,
    lastClickedAt: link.lastClickedAt || null,
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
  };
}

function headerValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] || '' : value || '';
}

function sendBackground(reply: FastifyReply, entry: BackgroundCacheEntry) {
  return reply
    .header('cache-control', 'public, max-age=3600, stale-while-revalidate=86400')
    .header('x-content-type-options', 'nosniff')
    .type(entry.contentType)
    .send(entry.body);
}

function detectBackgroundType(body: Buffer) {
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  const signature = body.subarray(0, 12).toString('ascii');
  if (signature.startsWith('GIF87a') || signature.startsWith('GIF89a')) return 'image/gif';
  if (signature.startsWith('RIFF') && signature.slice(8, 12) === 'WEBP') return 'image/webp';
  if (body.length >= 12 && body.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = body.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return '';
}
