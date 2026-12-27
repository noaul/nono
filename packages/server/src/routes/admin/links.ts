import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppServices } from '../../types.js';
import { requireAuth, requireBookmarkSpace, selectedSpace } from '../../plugins/auth.js';
import { sendOk } from '../../plugins/responses.js';
import { duplicateUrlKey, normalizeUrl } from '../../services/bookmark.service.js';
import { shortenBookmarkName } from '../../services/bookmark-name.service.js';
import { checkLinksHealth, shouldSkipLinkHealthCheck } from '../../services/link-health.service.js';
import { spaceSite } from '../../services/space-site.service.js';
import { isLinkHealthCheckEnabled } from '../../utils/site-settings.js';
import { LINK_HEALTH_STATUSES, normalizeTags, type FolderRecord, type LinkRecord } from '../../services/repository.js';
import { createSortOrder } from '../../utils/sort-order.js';
import { setAuditContext } from '../../plugins/audit.js';
import { numericParam } from '../../utils/route-params.js';
import { currentSessionId } from '../../services/session.service.js';
import { bookmarkForDeployment, requireVps } from '../../services/deployment-policy.js';

const linkUpdateSchema = z.object({
  folderId: z.coerce.number().int().positive().optional(),
  name: z.string().trim().max(240).optional(),
  url: z.string().trim().min(1).max(4096).optional(),
  icon: z.string().max(2048).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  sortOrder: z.coerce.number().finite().optional(),
  healthCheckEnabled: z.boolean().optional(),
  tags: z.array(z.string().max(200)).max(100).optional(),
});

const linkCreateSchema = z.object({
  folderId: z.coerce.number().int().positive().optional(),
  name: z.string().trim().max(240).optional().default(''),
  nameMode: z.enum(['auto', 'manual']).optional().default('auto'),
  url: z.string().trim().min(1).max(4096),
  icon: z.string().max(2048).optional().default(''),
  description: z.string().max(2000).optional().default(''),
  sortOrder: z.coerce.number().finite().optional(),
  /** Save even when the URL is already bookmarked ("save another copy"). */
  allowDuplicate: z.boolean().optional().default(false),
  tags: z.array(z.string().max(200)).max(100).optional().default([]),
});

const tagRenameSchema = z.object({
  from: z.string().trim().min(1).max(200),
  to: z.string().max(200),
});

const tagParamSchema = z.object({ name: z.string().trim().min(1).max(200) });

const lookupSchema = z.object({ url: z.string().trim().min(1).max(4096) });

const linkMoveSchema = z.object({
  linkId: z.coerce.number().int().positive(),
  targetFolderId: z.coerce.number().int().positive(),
  sourceIds: z.array(z.coerce.number().int().positive()).max(5000),
  targetIds: z.array(z.coerce.number().int().positive()).min(1).max(5000),
});

const linkSearchSchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
  folderId: z.coerce.number().int().positive().optional(),
  /** Exact tag match; omit for every tag. */
  tag: z.string().trim().min(1).max(200).optional(),
  health: z.enum(['unchecked', 'issues', 'ignored', ...LINK_HEALTH_STATUSES]).optional(),
});

export async function linkRoutes(app: FastifyInstance, services: AppServices) {
  const cloudflare = services.deploymentTarget === 'cloudflare';
  function adminBookmark(link: LinkRecord) {
    if (cloudflare) return bookmarkForDeployment(services, link);
    if (link.healthCheckEnabled !== false) return link;
    return { ...link, healthCheckUnavailable: shouldSkipLinkHealthCheck(link.url) };
  }

  app.get('/api/admin/links/search', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const input = linkSearchSchema.parse(request.query);
    if (input.health) requireVps(services, 'link health checks');
    const folders = await services.repo.listFolders(context);
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    let folderIds: number[] | undefined;
    if (input.folderId) {
      if (!byId.has(input.folderId)) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
      folderIds = descendantFolderIds(folders, input.folderId);
    }
    const hits = await services.repo.searchLinks(context, input.q, { limit: input.limit, folderIds, tag: input.tag, health: input.health });
    return sendOk(reply, {
      query: input.q,
      items: hits.map((hit) => ({ ...bookmarkForDeployment(services, hit), folderPath: folderPath(byId, hit.folderId) })),
    });
  });

  app.get('/api/admin/tags', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    return sendOk(reply, await services.repo.listTags(context));
  });

  // Renaming onto a tag a link already has merges the two on that link.
  app.put('/api/admin/tags/rename', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const input = tagRenameSchema.parse(request.body);
    const [to] = normalizeTags([input.to]);
    if (!to) throw Object.assign(new Error('Tag name is required'), { statusCode: 400 });
    const affected = await services.repo.listLinksWithTag(context, input.from);
    for (const link of affected) {
      await services.repo.updateLink(context, link.id, { tags: normalizeTags((link.tags || []).map((tag) => (tag === input.from ? to : tag))) });
    }
    setAuditContext(request, { action: 'update', resourceType: 'tag', resourceId: input.from, resourceLabel: to, details: { from: input.from, to, links: affected.length } });
    return sendOk(reply, { renamed: affected.length, name: to });
  });

  app.delete('/api/admin/tags/:name', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const { name } = tagParamSchema.parse(request.params);
    const affected = await services.repo.listLinksWithTag(context, name);
    for (const link of affected) {
      await services.repo.updateLink(context, link.id, { tags: (link.tags || []).filter((tag) => tag !== name) });
    }
    setAuditContext(request, { action: 'delete', resourceType: 'tag', resourceId: name, resourceLabel: name, details: { links: affected.length } });
    return sendOk(reply, { removed: affected.length });
  });

  // "Is this page bookmarked?" for the browser extension's toolbar badge.
  app.post('/api/admin/links/lookup', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    setAuditContext(request, { skip: true });
    const { url: raw } = lookupSchema.parse(request.body);
    let url: string;
    try {
      url = normalizeUrl(raw);
    } catch {
      return sendOk(reply, { saved: false });
    }
    const link = await services.repo.findLinkByUrl(context, url);
    if (!link) return sendOk(reply, { saved: false });
    const folders = await services.repo.listFolders(context);
    return sendOk(reply, {
      saved: true,
      link: {
        id: link.id,
        name: link.name,
        folderId: link.folderId,
        folderPath: folderPath(new Map(folders.map((folder) => [folder.id, folder])), link.folderId),
        tags: link.tags || [],
      },
    });
  });

  app.get('/api/admin/links', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    return sendOk(reply, (await services.repo.listLinks(context)).map(adminBookmark));
  });

  app.post('/api/admin/links', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const body = linkCreateSchema.parse(request.body);
    if (cloudflare && Object.hasOwn(request.body as object, 'healthCheckEnabled')) requireVps(services, 'link health checks');
    const url = normalizeUrl(body.url);
    const name = body.nameMode === 'manual' ? String(body.name || '').trim() || shortenBookmarkName('', url) : shortenBookmarkName(body.name, url);
    const { link: created, existing } = await services.repo.saveBookmark(context, {
      folderId: body.folderId,
      allowDuplicate: body.allowDuplicate,
      link: {
        name,
        url,
        icon: body.icon || '',
        description: body.description || '',
        sortOrder: Number(body.sortOrder || createSortOrder()),
        healthCheckEnabled: !cloudflare && !shouldSkipLinkHealthCheck(url),
        tags: normalizeTags(body.tags),
      },
    });
    if (existing) {
      setAuditContext(request, { skip: true });
      return sendOk(reply, { ...adminBookmark(created), existing: true });
    }
    setAuditContext(request, { action: 'create', resourceType: 'bookmark', resourceId: created.id, resourceLabel: created.name, details: { after: linkAuditSnapshot(created) } });
    return sendOk(reply, adminBookmark(created));
  });

  app.put('/api/admin/links/reorder', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const ids = uniqueNumericIds((request.body as any).ids);
    await services.repo.reorderLinks(context, ids);
    setAuditContext(request, { action: 'reorder', resourceType: 'bookmark', resourceId: ids.join(','), details: { ids } });
    return sendOk(reply, { ok: true });
  });

  app.put('/api/admin/links/move', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const body = linkMoveSchema.parse(request.body);
    const current = await services.repo.getLink(context, body.linkId);
    if (!current) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    const before = linkAuditSnapshot(current);
    const updated = await services.repo.moveLink(context, body.linkId, body.targetFolderId, body.sourceIds, body.targetIds);
    setAuditContext(request, {
      action: 'move',
      resourceType: 'bookmark',
      resourceId: updated.id,
      resourceLabel: updated.name,
      details: { before, after: linkAuditSnapshot(updated), sourceIds: body.sourceIds, targetIds: body.targetIds },
    });
    return sendOk(reply, adminBookmark(updated));
  });

  app.get('/api/admin/links/duplicates', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const links = await services.repo.listLinks(context);
    const groups = new Map<string, typeof links>();
    for (const link of links) {
      const key = duplicateUrlKey(link.url);
      groups.set(key, [...(groups.get(key) || []), bookmarkForDeployment(services, link)]);
    }
    return sendOk(reply, {
      groups: [...groups.entries()]
        .map(([url, items]) => ({ url, links: items }))
        .filter((group) => group.links.length > 1),
    });
  });

  app.post('/api/admin/links/bulk-move', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const body = request.body as any;
    const ids = uniqueNumericIds(body.ids);
    const folder = await services.repo.getFolder(context, Number(body.folderId));
    if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    const before = (await services.repo.getLinksByIds(context, ids)).map(linkAuditSnapshot);
    await services.repo.bulkMoveLinks(context, ids, folder.id, ids.map((_id, index) => createSortOrder(index)));
    const after = (await services.repo.getLinksByIds(context, ids)).map(linkAuditSnapshot);
    setAuditContext(request, { action: 'bulk_move', resourceType: 'bookmark', resourceId: ids.join(','), resourceLabel: folder.name, details: { before, after } });
    return sendOk(reply, { moved: ids.length });
  });

  app.post('/api/admin/links/bulk-delete', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const ids = uniqueNumericIds((request.body as any).ids);
    const owned = await services.repo.getLinksByIds(context, ids);
    if (owned.length !== ids.length) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    const deleteIds = ids;
    const before = owned.map(linkAuditSnapshot);
    await services.repo.deleteLinks(context, deleteIds);
    setAuditContext(request, { action: 'bulk_delete', resourceType: 'bookmark', resourceId: deleteIds.join(','), details: { before } });
    return sendOk(reply, { deleted: deleteIds.length });
  });

  app.post('/api/admin/links/health-check', async (request, reply) => {
    const user = await requireAuth(request, reply, services);
    if (!user) return;
    requireVps(services, 'link health checks');
    const space = await selectedSpace(request, services, user);
    const site = await spaceSite(services.repo, space, user.username);
    if (!isLinkHealthCheckEnabled(site.settings)) {
      throw Object.assign(new Error('Bookmark health check is disabled'), { statusCode: 400 });
    }
    const context = { userId: user.id, spaceId: space.id };
    // Only omission requests a full scan. An empty filtered selection must stay empty.
    const rawIds = (request.body as { ids?: unknown } | undefined)?.ids;
    const ids = rawIds === undefined ? undefined : uniqueNumericIds(rawIds);
    const selected = ids === undefined ? await services.repo.listLinks(context) : await services.repo.getLinksByIds(context, ids);
    if (ids && selected.length !== ids.length) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    const result = await checkLinksHealth(
      selected,
      services.safeRequester,
      {
        allowPrivateHosts: user.isOwner === true && currentSessionId(request) ? services.privateOutboundHosts : [],
        concurrency: 4,
      },
    );
    await services.repo.updateLinkHealth(context, result.results.map((item) => ({
      id: item.id,
      url: item.url,
      status: item.status,
      statusCode: item.statusCode,
      reason: item.reason,
      finalUrl: item.finalUrl,
      checkedAt: new Date(item.checkedAt),
    })));
    return sendOk(reply, result);
  });

  app.post('/api/admin/links/health-repair', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    requireVps(services, 'link health checks');
    const ids = uniqueNumericIds((request.body as any)?.ids);
    const ownedLinks = await services.repo.getLinksByIds(context, ids);
    if (ownedLinks.length !== ids.length) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    const byId = new Map(ownedLinks.map((link) => [link.id, link]));
    const repaired: LinkRecord[] = [];

    for (const id of ids) {
      const link = byId.get(id);
      const finalUrl = link?.healthStatus === 'redirected' ? validRepairUrl(link.healthFinalUrl) : null;
      if (!link || !finalUrl) continue;
      repaired.push(await services.repo.updateLink(context, link.id, {
        url: finalUrl,
        healthStatus: 'ok',
        healthReason: null,
        healthFinalUrl: null,
      }));
    }

    return sendOk(reply, { repaired: repaired.length, skipped: ids.length - repaired.length, links: repaired });
  });

  app.put('/api/admin/links/:id', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const { tags, ...fields } = linkUpdateSchema.parse(request.body);
    if (fields.healthCheckEnabled !== undefined) requireVps(services, 'link health checks');
    const body: Partial<LinkRecord> = fields;
    if (tags) body.tags = normalizeTags(tags);
    const linkId = numericParam(request);
    const current = await services.repo.getLink(context, linkId);
    if (!current) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    const before = linkAuditSnapshot(current);
    if ('url' in body) {
      body.url = normalizeUrl(String(body.url ?? ''));
      if (body.url !== current.url) {
        Object.assign(body, {
          ...(shouldSkipLinkHealthCheck(body.url) ? { healthCheckEnabled: false } : {}),
          healthStatus: null,
          healthStatusCode: null,
          healthReason: null,
          healthFinalUrl: null,
          healthCheckedAt: null,
        });
      }
    }
    if (body.healthCheckEnabled === false) {
      Object.assign(body, {
        healthStatus: null,
        healthStatusCode: null,
        healthReason: null,
        healthFinalUrl: null,
        healthCheckedAt: null,
      });
    }
    if ('folderId' in body) {
      const folder = await services.repo.getFolder(context, Number(body.folderId));
      if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
      body.folderId = folder.id;
      if (current.folderId !== Number(body.folderId)) body.sortOrder = createSortOrder();
    }
    const updated = await services.repo.updateLink(context, linkId, body);
    setAuditContext(request, { action: 'update', resourceType: 'bookmark', resourceId: updated.id, resourceLabel: updated.name, details: { before, after: linkAuditSnapshot(updated) } });
    return sendOk(reply, adminBookmark(updated));
  });

  app.delete('/api/admin/links/:id', async (request, reply) => {
    const context = await requireBookmarkSpace(request, reply, services);
    if (!context) return;
    const id = numericParam(request);
    const before = await services.repo.getLink(context, id);
    await services.repo.deleteLink(context, id);
    setAuditContext(request, { action: 'delete', resourceType: 'bookmark', resourceId: id, resourceLabel: before?.name || null, details: { before: before ? linkAuditSnapshot(before) : null } });
    return sendOk(reply, { ok: true });
  });
}

function uniqueNumericIds(value: unknown) {
  return [...new Set((Array.isArray(value) ? value : []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
}

function validRepairUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function linkAuditSnapshot(link: LinkRecord) {
  return {
    id: link.id,
    folderId: link.folderId,
    name: link.name,
    url: link.url,
    icon: link.icon || '',
    description: link.description || '',
    sortOrder: link.sortOrder,
    healthCheckEnabled: link.healthCheckEnabled !== false,
    tags: link.tags || [],
  };
}

function descendantFolderIds(folders: FolderRecord[], rootId: number) {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return [...ids];
}

function folderPath(byId: Map<number, FolderRecord>, folderId: number) {
  const names: string[] = [];
  const seen = new Set<number>();
  for (let folder = byId.get(folderId); folder && !seen.has(folder.id); folder = folder.parentId ? byId.get(folder.parentId) : undefined) {
    seen.add(folder.id);
    names.unshift(folder.name);
  }
  return names;
}
