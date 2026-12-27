import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppServices } from '../../types.js';
import { createSortOrder } from '../../utils/sort-order.js';
import { computeAccess } from '../access-policy.service.js';
import { duplicateUrlKey, normalizeUrl } from '../bookmark.service.js';
import { shouldSkipLinkHealthCheck } from '../link-health.service.js';
import { normalizeTags, type LinkRecord, type Repository } from '../repository.js';
import { assertQuota, type SpaceContext, type SpaceRecord } from '../space.service.js';
import { BookmarkToolError, getFolderAccess, inGrantSpace, toolError } from './bookmark-access.js';
import { folderVersion, moveItem, signMove, verifyMove } from './move-preview.js';

type Grant = SpaceContext & { allSpaces?: boolean; scopes: string[]; id: string };
type Scope = 'bookmarks:read' | 'bookmarks:write' | 'bookmarks:organize';
type ToolOperation<T> = (input: T, context: SpaceContext) => Promise<Record<string, unknown>>;

const idSchema = z.number().int().positive().max(2_147_483_647);
const tagsSchema = z.array(z.string().max(200)).max(100);
const pagination = {
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
};
const filters = {
  folderId: idSchema.optional(),
  tag: z.string().trim().min(1).max(200).optional(),
};
const bookmarkInput = z.strictObject({
  url: z.string().describe('An absolute HTTP or HTTPS URL.'),
  folderId: idSchema.optional(),
  name: z.string().trim().min(1).max(240).optional(),
  description: z.string().max(2000).optional(),
  tags: tagsSchema.optional(),
});
type BookmarkInput = z.infer<typeof bookmarkInput>;
type Page = { limit?: number; offset?: number };
const moveInput = z.strictObject({
  action: z.enum(['preview', 'commit']),
  targetFolderId: idSchema.optional(),
  bookmarkIds: z.array(idSchema).min(1).max(10).optional(),
  previewToken: z.string().min(1).max(4096).optional(),
});
const moveAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), targetFolderId: idSchema, bookmarkIds: z.array(idSchema).min(1).max(10) }),
  z.strictObject({ action: z.literal('commit'), previewToken: z.string().min(1).max(4096) }),
]);

function page<T, R>(items: T[], options: Page, map: (item: T) => R) {
  const offset = options.offset ?? 0;
  const end = offset + (options.limit ?? 25);
  return { items: items.slice(offset, end).map(map), nextOffset: end < items.length ? end : null };
}

function urlForTool(value: string) {
  try {
    const trimmed = value.trim();
    if (trimmed.length > 4096 || !/^https?:\/\//i.test(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error();
    const normalized = normalizeUrl(trimmed);
    const parsed = new URL(normalized);
    if (parsed.username || parsed.password || normalized.length > 4096) throw new Error();
    return normalized;
  } catch {
    throw new BookmarkToolError('INVALID_URL', 'Enter an absolute HTTP or HTTPS URL without embedded credentials.');
  }
}

async function accountPolicy(repo: Repository, context: SpaceContext) {
  const [user, policy] = await Promise.all([repo.findUserById(context.userId), repo.getAccessPolicy()]);
  if (!user || user.status === 'disabled') throw new BookmarkToolError('SPACE_NOT_FOUND', 'The authorized space is unavailable.');
  return { user, policy };
}

async function checkBatch(repo: Repository, context: SpaceContext, count: number) {
  const { user, policy } = await accountPolicy(repo, context);
  assertQuota(user, policy, 'batch', 0, count);
}

function knownBookmark(id: number, links: LinkRecord[], visible: (folderId: number) => boolean) {
  const link = links.find((item) => item.id === id);
  if (!link || !visible(link.folderId)) throw new BookmarkToolError('BOOKMARK_NOT_FOUND', 'Bookmark not found in the authorized space.');
  return link;
}

export function registerBookmarkTools(
  server: McpServer,
  services: AppServices,
  grant: Grant,
  report?: (name: string, success: boolean, spaceId?: number) => void,
) {
  const scopes = new Set(grant.scopes);
  const inSpace = <T>(context: SpaceContext, work: (repo: Repository, space: SpaceRecord) => Promise<T>) => inGrantSpace(services, context, work);

  function tool<S extends z.ZodObject>(
    name: string, scope: Scope, description: string, inputSchema: S, operation: ToolOperation<z.output<S>>,
  ) {
    const fullName = `nono_${name}`;
    const readOnlyHint = scope === 'bookmarks:read' || name === 'find_duplicates';
    const destructiveHint = name === 'update_bookmark' || name === 'move_bookmarks';
    const scoped = grant.allSpaces && name !== 'list_spaces';
    const schema = scoped ? inputSchema.extend({
      spaceId: idSchema.optional().describe('Target space from nono_list_spaces. Defaults to the current default space.'),
    }) : inputSchema;
    const handler = async (args: Record<string, unknown>) => {
      const { spaceId, ...input } = args;
      const context: SpaceContext = { userId: grant.userId, spaceId: grant.spaceId };
      let success = false;
      try {
        if (!scopes.has(scope)) throw new BookmarkToolError('SCOPE_REQUIRED', `This tool requires ${scope}.`);
        if (grant.allSpaces) {
          const target = await services.repo.getSpace(typeof spaceId === 'number'
            ? { userId: grant.userId, spaceId } : grant.userId);
          if (!target || target.archivedAt || target.userId !== grant.userId) {
            throw new BookmarkToolError('SPACE_NOT_FOUND', 'The space is unavailable.');
          }
          context.spaceId = target.id;
        }
        const result = await operation(input as z.output<S>, context);
        const data = { spaceId: context.spaceId, ...result };
        success = !Array.isArray(result.results) || result.results.every((item: { status: string }) => item.status !== 'failed');
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data };
      } catch (error) {
        const data = { spaceId: context.spaceId, error: toolError(error) };
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data };
      } finally {
        if (grant.allSpaces) report?.(fullName, success, context.spaceId);
        else report?.(fullName, success);
      }
    };
    server.registerTool(fullName, {
      inputSchema: schema as z.ZodType,
      description,
      annotations: {
        readOnlyHint,
        ...(readOnlyHint ? {} : { destructiveHint, idempotentHint: true }),
        openWorldHint: false,
      },
    }, (input) => handler(input as Record<string, unknown>));
  }

  if (grant.allSpaces) {
    tool('list_spaces', 'bookmarks:read', 'List available spaces. Pass an id as spaceId on other tools.', z.strictObject({}), async () => ({
      items: (await services.repo.listSpaces(grant.userId)).filter(space => !space.archivedAt)
        .map(({ id, name, slug, isDefault }) => ({ id, name, slug, isDefault })),
    }));
  }

  tool('get_quota', 'bookmarks:read', 'Show bookmark, folder, and batch capacity for the authorized space.', z.strictObject({}), (_, context) =>
    inSpace(context, async (repo) => {
      const [{ user, policy }, folders, links] = await Promise.all([
        accountPolicy(repo, context), repo.listFolders(context), repo.listLinks(context),
      ]);
      const { quotas } = computeAccess(user, policy);
      return {
        folders: { used: folders.length, limit: quotas.folders.limit },
        bookmarks: { used: links.length, limit: quotas.bookmarks.limit },
        batch: { limit: Math.min(10, quotas.batch.limit) },
      };
    }));

  tool('list_folders', 'bookmarks:read', 'List visible folder IDs and full paths. Use IDs when names are ambiguous.', z.strictObject(pagination), (input, context) =>
    inSpace(context, async (repo, space) => {
      const { folders, access } = await getFolderAccess(repo, space);
      return page(folders.filter((row) => access.visible(row.id)), input, access.folderView);
    }));

  tool('list_tags', 'bookmarks:read', 'List tags on bookmarks in visible folders.', z.strictObject(pagination), (input, context) =>
    inSpace(context, async (repo, space) => {
      const { access } = await getFolderAccess(repo, space);
      const counts = new Map<string, number>();
      for (const link of await repo.listLinks(context)) {
        if (access.visible(link.folderId)) {
          for (const tag of new Set(link.tags ?? [])) counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }
      const tags = [...counts].map(([name, count]) => ({ name, count }))
        .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
      return page(tags, input, (tag) => tag);
    }));

  tool('list_bookmarks', 'bookmarks:read', 'Browse bookmarks, optionally filtering by a folder and its descendants or an exact tag.',
    z.strictObject({ ...pagination, ...filters }), (input, context) =>
      inSpace(context, async (repo, space) => {
        const { access } = await getFolderAccess(repo, space);
        const visible = new Set(access.matching(input.folderId));
        const links = input.tag !== undefined ? await repo.listLinksWithTag(context, input.tag) : await repo.listLinks(context);
        return page(links.filter((link) => visible.has(link.folderId)), input, access.bookmarkView);
      }));

  tool('search_bookmarks', 'bookmarks:read', 'Search bookmark titles, URLs and descriptions, including Chinese text.',
    z.strictObject({ ...pagination, ...filters, query: z.string().trim().min(1).max(200) }), (input, context) =>
      inSpace(context, async (repo, space) => {
        const { access } = await getFolderAccess(repo, space);
        const folderIds = access.matching(input.folderId);
        const limit = (input.offset ?? 0) + (input.limit ?? 25) + 1;
        const hits = folderIds.length ? await repo.searchLinks(context, input.query, { folderIds, limit, tag: input.tag }) : [];
        return page(hits, input, access.bookmarkView);
      }));

  tool('lookup_bookmark', 'bookmarks:read', 'Look for an exact normalized URL in visible folders.',
    z.strictObject({ ...pagination, ...filters, url: z.string() }), (input, context) =>
      inSpace(context, async (repo, space) => {
        const url = urlForTool(input.url);
        const { access } = await getFolderAccess(repo, space);
        const visible = new Set(access.matching(input.folderId));
        if (!await repo.findLinkByUrl(context, url)) return { items: [], nextOffset: null };
        const links = input.tag !== undefined ? await repo.listLinksWithTag(context, input.tag) : await repo.listLinks(context);
        return page(links.filter((link) => link.url === url && visible.has(link.folderId)), input, access.bookmarkView);
      }));

  async function saveBookmark(input: BookmarkInput, context: SpaceContext) {
    const url = urlForTool(input.url);
    return inSpace(context, async (repo, space) => {
      const { folders, access } = await getFolderAccess(repo, space, true);
      const folderId = input.folderId ?? folders.find((folder) => folder.isInbox)?.id;
      if (folderId !== undefined) access.writable(folderId);
      const saveInput = {
        folderId,
        link: {
          url, name: input.name ?? url.slice(0, 240), description: input.description ?? '',
          tags: normalizeTags(input.tags ?? []), sortOrder: createSortOrder(),
          healthCheckEnabled: services.deploymentTarget !== 'cloudflare' && !shouldSkipLinkHealthCheck(url),
        },
      };
      let result = await repo.saveBookmark(context, saveInput);
      if (result.existing && !access.visible(result.link.folderId)) {
        // An inaccessible duplicate cannot affect the tool's response. Look for an accessible copy first.
        const visibleCopy = (await repo.listLinks(context)).filter((link) => link.url === url && access.visible(link.folderId))
          .reduce<LinkRecord | undefined>((oldest, link) => !oldest || link.id < oldest.id ? link : oldest, undefined);
        result = visibleCopy ? { existing: true, link: visibleCopy }
          : await repo.saveBookmark(context, { ...saveInput, allowDuplicate: true });
      }
      return {
        status: result.existing ? 'existing' : 'created',
        ...(!result.existing || scopes.has('bookmarks:read')
          ? { bookmark: { id: result.link.id, folderId: result.link.folderId } } : {}),
      };
    });
  }

  tool('create_bookmark', 'bookmarks:write', 'Save a bookmark to a private folder. Without a folder ID, use the private inbox.', bookmarkInput, saveBookmark);

  tool('batch_create_bookmarks', 'bookmarks:write', 'Save 1–10 bookmarks. Each item reports whether it was created, already exists, or failed.',
    z.strictObject({ bookmarks: z.array(z.union([bookmarkInput, z.unknown()])).min(1).max(10) }), async ({ bookmarks }, context) => {
      await inSpace(context, (repo) => checkBatch(repo, context, bookmarks.length));
      const results = [];
      for (const [index, input] of bookmarks.entries()) {
        try {
          const bookmark = bookmarkInput.safeParse(input);
          if (!bookmark.success) throw new BookmarkToolError('INVALID_BOOKMARK', 'Provide a URL and supported bookmark fields.');
          results.push({ index, ...await saveBookmark(bookmark.data, context) });
        } catch (error) {
          results.push({ index, status: 'failed', error: toolError(error) });
        }
      }
      return { results };
    });

  tool('create_folder', 'bookmarks:organize', 'Create a private folder. Use a parent folder ID to place it under an existing folder.',
    z.strictObject({ name: z.string().trim().min(1).max(120), parentId: idSchema.optional() }), (input, context) =>
      inSpace(context, async (repo, space) => {
        const { folders, access } = await getFolderAccess(repo, space, true);
        const parentId = input.parentId ?? null;
        if (parentId !== null) access.writable(parentId);
        const existing = folders.filter((item) =>
          (item.parentId ?? null) === parentId && !item.isInbox && item.name === input.name && access.visible(item.id));
        if (existing.length > 1) {
          const choices = existing.slice(0, 10).map((item) => ({ id: item.id, path: access.folderView(item).path }));
          throw new BookmarkToolError('AMBIGUOUS_FOLDER', 'Multiple folders have that name here. Choose a folder ID.', choices);
        }
        if (existing.length) return { status: 'existing', folder: access.folderView(existing[0]) };
        const folder = await repo.createFolder({ ...context, name: input.name, parentId, visibility: 'private', sortOrder: createSortOrder() });
        const parentPath = parentId === null ? [] : access.trail(parentId).map((item) => item.name);
        return { status: 'created', folder: { id: folder.id, name: folder.name, parentId, path: [...parentPath, folder.name], isInbox: false } };
      }));

  tool('update_bookmark', 'bookmarks:organize', 'Update the title, description, or tags of a bookmark in a private folder.',
    z.strictObject({
      bookmarkId: idSchema,
      name: z.string().trim().min(1).max(240).optional(),
      description: z.string().max(2000).nullable().optional(),
      tags: tagsSchema.optional(),
    }), (input, context) =>
      inSpace(context, async (repo, space) => {
        const { access } = await getFolderAccess(repo, space, true);
        const link = knownBookmark(input.bookmarkId, await repo.getLinksByIds(context, [input.bookmarkId]), access.visible);
        access.writable(link.folderId);
        const changes: Partial<LinkRecord> = {};
        if (input.name !== undefined && input.name !== link.name) changes.name = input.name;
        if (input.description !== undefined && input.description !== (link.description ?? null)) changes.description = input.description;
        if (input.tags !== undefined) {
          const tags = normalizeTags(input.tags);
          if (tags.length !== (link.tags ?? []).length || tags.some((tag, index) => tag !== link.tags?.[index])) changes.tags = tags;
        }
        const updated = Object.keys(changes).length ? await repo.updateLink(context, link.id, changes) : link;
        return { bookmark: access.bookmarkView(updated) };
      }));

  tool('move_bookmarks', 'bookmarks:organize',
    'Preview the impact of moving bookmarks, then commit with the returned token after the user confirms. Both source and destination must be private and unshared.',
    moveInput, (args, context) => {
      const parsed = moveAction.safeParse(args);
      if (!parsed.success) throw new BookmarkToolError('INVALID_MOVE_ACTION', 'A preview needs bookmark IDs and a destination. A commit needs only its preview token.');
      const input = parsed.data;
      return inSpace(context, async (repo, space) => {
        const { access } = await getFolderAccess(repo, space, true);
        const token = input.action === 'commit' ? verifyMove(services.sessionSecret, { ...context, id: grant.id }, input.previewToken) : null;
        const targetFolderId = input.action === 'preview' ? input.targetFolderId : token!.targetFolderId;
        const ids = input.action === 'preview' ? [...new Set(input.bookmarkIds)] : token!.items.map((item) => item.id);
        await checkBatch(repo, context, ids.length);
        const target = access.writable(targetFolderId);
        const targetVersion = folderVersion(access.trail(target.id));
        const links = await repo.getLinksByIds(context, ids);
        const selected = ids.map((id) => knownBookmark(id, links, access.visible));
        const snapshots = selected.map((link) => {
          access.writable(link.folderId);
          return moveItem(link, access.trail(link.folderId));
        });

        if (!token) {
          const items = snapshots.map((item, index) => ({ ...item, sortOrder: createSortOrder(index) }));
          const preview = signMove(services.sessionSecret, { ...context, id: grant.id }, { targetFolderId, target: targetVersion, items });
          return {
            ...preview,
            targetFolder: access.folderView(target),
            bookmarks: selected.map((link) => ({
              id: link.id, name: link.name, sourceFolderId: link.folderId,
              sourcePath: access.trail(link.folderId).map((folder) => folder.name),
              willMove: link.folderId !== targetFolderId,
            })),
          };
        }

        const expected = token.items.filter((item) => item.fromFolderId !== target.id);
        if (token.target === targetVersion && expected.length && token.items.every((item, index) =>
          selected[index].folderId === target.id && item.content === snapshots[index].content &&
          (item.fromFolderId === target.id ? item.version === snapshots[index].version : item.sortOrder === selected[index].sortOrder))) {
          return { targetFolderId, moved: expected.length, alreadyApplied: true };
        }
        if (token.target !== targetVersion || token.items.some((item, index) =>
          item.fromFolderId !== snapshots[index].fromFolderId || item.version !== snapshots[index].version)) {
          throw new BookmarkToolError('STALE_PREVIEW', 'The bookmarks or destination changed. Request a new move preview.');
        }
        if (expected.length) await repo.bulkMoveLinks(context, expected.map((item) => item.id), target.id, expected.map((item) => item.sortOrder));
        return { targetFolderId, moved: expected.length, alreadyApplied: false };
      });
    });

  tool('find_duplicates', 'bookmarks:organize', 'List groups of visible bookmarks with the same normalized URL. Each group includes its count and up to 10 examples.',
    z.strictObject(pagination), (input, context) =>
      inSpace(context, async (repo, space) => {
        const { access } = await getFolderAccess(repo, space);
        const byUrl = new Map<string, LinkRecord[]>();
        for (const link of await repo.listLinks(context)) {
          if (!access.visible(link.folderId)) continue;
          let url: string;
          try { url = duplicateUrlKey(link.url); } catch { continue; }
          const duplicates = byUrl.get(url) ?? [];
          duplicates.push(link);
          byUrl.set(url, duplicates);
        }
        const groups = [...byUrl].filter(([, bookmarks]) => bookmarks.length > 1);
        const result = page(groups, input, ([url, bookmarks]) => ({
          url, count: bookmarks.length, bookmarks: bookmarks.slice(0, 10).map(({ id, folderId, name }) => ({
            id, folderId, name, path: access.trail(folderId).map((folder) => folder.name),
          })),
        }));
        return { groups: result.items, nextOffset: result.nextOffset };
      }));
}
