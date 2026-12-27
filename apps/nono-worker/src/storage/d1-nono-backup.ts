import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BackupModuleAdapter } from '../../../../packages/server/src/services/backup-center.service.js';
import { normalizeTags } from '../../../../packages/server/src/services/repository.js';
import { buildSearchText, tokenizeForCjkFts } from '../search.js';

function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

const id = z.number().int().positive();
const count = z.number().int().default(0);
const optionalText = z.string().nullish().transform(value => value || null);
const date = optionalText.refine(value => !value || Number.isFinite(Date.parse(value)));
const jsonObject = z.record(z.string(), z.unknown()).default({});
const flag = z.boolean().default(false);
const spaceSchema = z.object({
  id, ordinal: id, slug: z.string().trim(), legacySlug: optionalText, name: z.string(),
  visibility: z.enum(['legacy', 'private', 'public']).default('private'),
  listed: flag, isDefault: flag, isHome: flag, appearance: jsonObject, archivedAt: date,
});
const coreSchema = z.object({
  kind: z.literal('nono.core-backup'), version: z.union([z.literal(1), z.literal(2)]), module: z.literal('nono'),
  exportedAt: z.string().optional(), user: z.object({ displayName: z.string().optional() }).optional(),
  sites: z.array(z.object({
    id: id.optional(), name: z.string(), slug: z.string(), description: z.string().default(''),
    backgroundImage: optionalText, backgroundColor: z.string().default('#000000'), fontColor: z.string().default('#ffffff'),
    searchUrlTemplate: z.string().default('https://www.google.com/search?q={query}'),
    localSearchFirst: z.boolean().default(true), guestAccessEnabled: flag, guestAccessPasswordHash: optionalText, settings: jsonObject,
  })).max(1),
  spaces: z.array(spaceSchema).nonempty().optional(),
  folders: z.array(z.object({
    id, spaceId: id.optional(), parentId: id.nullish(), name: z.string(), icon: optionalText,
    description: optionalText, sortOrder: count, passwordHash: optionalText, passwordHint: optionalText,
    visibility: z.enum(['inherited', 'private', 'public']).default('inherited'), isInbox: flag,
  })),
  links: z.array(z.object({
    id: id.optional(), folderId: id, name: z.string(), url: z.string(), icon: optionalText, description: optionalText,
    sortOrder: count, healthCheckEnabled: z.boolean().default(true), healthStatus: optionalText,
    healthStatusCode: z.number().int().nullish(), healthReason: optionalText, healthFinalUrl: optionalText,
    healthCheckedAt: date, clickCount: count, lastClickedAt: date, readLaterAt: date, readAt: date,
    tags: z.array(z.string()).default([]),
  })),
  folderShares: z.array(z.object({
    id: id.optional(), spaceId: id, folderId: id, tokenHash: z.string().trim().min(1),
    tokenEncrypted: z.string().trim().min(1), expiresAt: date, viewCount: count, lastViewedAt: date,
  })).default([]),
  trashItems: z.array(z.object({
    id: z.string().optional(), spaceId: id, kind: z.string().trim().min(1), entityId: count,
    label: z.string(), payload: jsonObject, deletedAt: date,
  })).default([]),
});

type Core = z.infer<typeof coreSchema>;
type Row = Record<string, unknown>;

function checkCore(value: unknown): Core {
  const result = coreSchema.safeParse(value);
  if (!result.success) throw httpError(400, 'Invalid NoNo core backup');
  const data = result.data;
  if ((data.version === 2) !== Boolean(data.spaces)) throw httpError(400, 'Invalid NoNo backup version or spaces');
  const spaces = data.spaces ?? [];
  const spaceIds = new Set(spaces.map(s => s.id));
  const aliases = spaces.flatMap(s => s.legacySlug ? [s.legacySlug.toLowerCase()] : []);
  if (data.spaces && (
    spaces.filter(s => s.isDefault).length !== 1 || spaces.filter(s => s.isHome).length > 1 ||
    spaceIds.size !== spaces.length || new Set(spaces.map(s => s.ordinal)).size !== spaces.length ||
    new Set(spaces.map(s => s.slug)).size !== spaces.length || new Set(aliases).size !== aliases.length ||
    spaces.some(s => (s.archivedAt && (s.isDefault || s.isHome)) ||
      (s.slug !== String(s.ordinal) && !/^[a-z][a-z0-9_-]{0,39}$/.test(s.slug)))
  )) throw httpError(400, 'Invalid NoNo space settings');

  const folders = new Map(data.folders.map(f => [f.id, f]));
  const checked = new Set<number>();
  const inboxes = new Set<number>();
  if (folders.size !== data.folders.length) throw httpError(400, 'Duplicate NoNo folder');
  for (const folder of data.folders) {
    const scope = data.spaces ? folder.spaceId ?? 0 : 0;
    if (data.spaces && !spaceIds.has(scope)) throw httpError(400, 'Unknown NoNo folder space');
    if (folder.isInbox && inboxes.has(scope)) throw httpError(400, 'Duplicate NoNo inbox');
    if (folder.isInbox) inboxes.add(scope);
    const path = new Set<number>();
    let current = folder;
    while (current.parentId != null && !checked.has(current.id)) {
      const parent = folders.get(current.parentId);
      if (!parent || path.has(current.id) || (data.spaces && parent.spaceId !== current.spaceId)) {
        throw httpError(400, 'Invalid NoNo folder hierarchy');
      }
      path.add(current.id);
      current = parent;
    }
    for (const key of path) checked.add(key);
  }
  if (data.links.some(link => !folders.has(link.folderId))) throw httpError(400, 'Unknown NoNo link folder');
  if (data.folderShares.some(s => !spaceIds.has(s.spaceId) || folders.get(s.folderId)?.spaceId !== s.spaceId) ||
      new Set(data.folderShares.map(s => s.tokenHash)).size !== data.folderShares.length) {
    throw httpError(400, 'Invalid NoNo folder share');
  }
  if (data.trashItems.some(item => !spaceIds.has(item.spaceId))) throw httpError(400, 'Unknown NoNo trash space');
  return data;
}

function parseCore(body: Buffer) {
  let parsed: unknown;
  try { parsed = JSON.parse(body.toString('utf8')); }
  catch { throw httpError(400, 'Invalid NoNo backup JSON'); }
  return checkCore(parsed);
}

// checkCore also applies the export allowlist. Do not expose ownership, internal indexes or future D1 columns.
function portableRow(row: Row) {
  const result: Row = {};
  for (const [column, value] of Object.entries(row)) {
    const field = column.replace(/_json$/, '').replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    if (column.endsWith('_json')) result[field] = JSON.parse(String(value));
    else if (['isDefault', 'isHome', 'listed', 'localSearchFirst', 'guestAccessEnabled', 'isInbox', 'healthCheckEnabled'].includes(field)) {
      result[field] = Boolean(value);
    } else result[field] = value;
  }
  return result;
}

async function exportCore(db: D1Database, userId: number) {
  const queries = [
    'SELECT display_name FROM users WHERE id = ?',
    'SELECT * FROM sites WHERE user_id = ?',
    'SELECT * FROM spaces WHERE user_id = ? ORDER BY ordinal, id',
    'SELECT * FROM folders WHERE user_id = ? ORDER BY space_id, sort_order, id',
    'SELECT * FROM links WHERE user_id = ? ORDER BY sort_order, id',
    'SELECT * FROM folder_shares WHERE user_id = ? ORDER BY id',
    'SELECT * FROM trash_items WHERE user_id = ? ORDER BY deleted_at, id',
  ];
  const [users, sites, spaces, folders, links, folderShares, trashItems] =
    await db.batch<Row>(queries.map(sql => db.prepare(sql).bind(userId)));
  if (!users.results.length) throw httpError(404, 'NoNo user not found');
  if (!spaces.results.length) throw httpError(409, 'NoNo user has no bookmark spaces to export');
  const core = checkCore({
    kind: 'nono.core-backup', module: 'nono', version: 2, exportedAt: new Date().toISOString(),
    user: portableRow(users.results[0]), sites: sites.results.map(portableRow), spaces: spaces.results.map(portableRow),
    folders: folders.results.map(portableRow), links: links.results.map(portableRow),
    folderShares: folderShares.results.map(portableRow), trashItems: trashItems.results.map(portableRow),
  });
  return Buffer.from(JSON.stringify(core));
}

// Only locally defined table and column names reach SQL. JSON rows avoid D1's per-statement
// bind limit and let SQLite check all parent references at the end of the folder INSERT.
function insertRows(db: D1Database, statements: D1PreparedStatement[], table: string, rows: Row[], conflict = '') {
  if (!rows.length) return;
  const columns = Object.keys(rows[0]);
  const values = columns.map(key => "json_extract(value, '$." + key + "')");
  const sql = `INSERT INTO ${table} (${columns.join(',')}) SELECT ${values.join(',')} FROM json_each(?) WHERE true ${conflict}`;
  for (let start = 0; start < rows.length; start += 250) {
    statements.push(db.prepare(sql).bind(JSON.stringify(rows.slice(start, start + 250))));
  }
}

function remapPayload(item: Core['trashItems'][number], userId: number, spaceId: number, folders: Map<number, number>) {
  const payload = item.payload;
  const remap = (value: unknown) => folders.get(Number(value)) ?? value;
  if (item.kind === 'bookmark' && payload.link && typeof payload.link === 'object') {
    const link = payload.link as Row;
    link.folderId = remap(link.folderId);
  }
  if (Array.isArray(payload.folders)) {
    const deleted = new Set(payload.folders.map(folder => folder?.id));
    for (const folder of payload.folders) {
      if (!folder || typeof folder !== 'object') throw httpError(400, 'Invalid NoNo trash folder');
      folder.userId = userId;
      folder.spaceId = spaceId;
      if (!deleted.has(folder.parentId)) folder.parentId = remap(folder.parentId);
    }
  }
  return JSON.stringify(payload);
}

async function restoreCore(db: D1Database, userId: number, core: Core) {
  const spaces = core.spaces ?? [];
  const site = core.sites[0];
  const aliases = [site?.slug, ...spaces.map(s => s.legacySlug)].filter(Boolean);
  // Check global addresses (including owner short URLs) against other accounts.
  const conflict = db.prepare(`WITH addresses AS (
      SELECT username AS address FROM users WHERE id <> ?1
      UNION ALL SELECT slug FROM sites WHERE user_id <> ?1
      UNION ALL SELECT legacy_slug FROM spaces WHERE user_id <> ?1
      UNION ALL SELECT s.slug FROM spaces s JOIN users u ON u.id = s.user_id WHERE u.is_owner = 1 AND u.id <> ?1
    ) SELECT 1 FROM addresses WHERE address COLLATE NOCASE IN (
      SELECT value FROM json_each(?2)
      UNION ALL SELECT value FROM json_each(?3) WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1 AND is_owner = 1)
    ) LIMIT 1`).bind(userId, JSON.stringify(aliases), JSON.stringify(spaces.map(s => s.slug)));
  const [users, existing, sequences, collisions, columns] = await db.batch<Row>([
    db.prepare('SELECT is_owner FROM users WHERE id = ?').bind(userId),
    db.prepare('SELECT id, ordinal, is_default, archived_at FROM spaces WHERE user_id = ? ORDER BY ordinal').bind(userId),
    db.prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('spaces','folders','links')"),
    conflict,
    db.prepare('PRAGMA table_info(links)'),
  ]);
  const user = users.results[0];
  if (!user) throw httpError(404, 'NoNo user not found');
  if (collisions.results.length) throw httpError(409, 'NoNo address conflicts with another account');
  if (!user.is_owner && spaces.some(s => s.isHome)) throw httpError(409, 'Only the site owner can restore a homepage space');
  const previous = existing.results;
  if (!core.spaces && (previous.length !== 1 || previous[0].ordinal !== 1 || !previous[0].is_default || previous[0].archived_at)) {
    throw httpError(409, 'Legacy backups require a single active default space');
  }
  const now = new Date().toISOString();
  const seq = new Map(sequences.results.map(r => [String(r.name), Number(r.seq)]));
  function next(table: string) {
    const value = (seq.get(table) ?? 0) + 1;
    if (!Number.isSafeInteger(value)) throw httpError(409, 'NoNo ID range exhausted');
    seq.set(table, value);
    return value;
  }
  const statements: D1PreparedStatement[] = [];
  const execute = (sql: string, ...args: unknown[]) => statements.push(db.prepare(sql).bind(...args));

  // Reject a stale restore plan inside the same transaction. In particular never reuse
  // an ID that was allocated (even if subsequently deleted) after reading the sequences.
  const guard = `SELECT CASE WHEN
    (SELECT is_owner FROM users WHERE id = ?1) IS ?2 AND
    (SELECT json_group_array(json_array(id, ordinal, is_default, archived_at)) FROM
       (SELECT * FROM spaces WHERE user_id = ?1 ORDER BY ordinal)) = ?3 AND
    NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name IN ('spaces','folders','links')
      AND seq <> coalesce(json_extract(?4, '$.' || name), 0))
    THEN 1 ELSE json('stale backup restore plan') END`;
  execute(guard, userId, user.is_owner,
    JSON.stringify(previous.map(s => [s.id, s.ordinal, s.is_default, s.archived_at])), JSON.stringify(Object.fromEntries(seq)));
  for (const table of ['links_fts', 'folder_shares', 'trash_items', 'links']) {
    execute(`DELETE FROM ${table} WHERE user_id = ?`, userId);
  }
  execute('UPDATE folders SET parent_id = NULL WHERE user_id = ? AND parent_id IS NOT NULL', userId);
  execute('DELETE FROM folders WHERE user_id = ?', userId);
  const highest = spaces.reduce((max, s) => Math.max(max, s.ordinal), 1);
  execute(`UPDATE users SET display_name = coalesce(?, display_name),
    space_ordinal_high_watermark = max(space_ordinal_high_watermark, ?), updated_at = ? WHERE id = ?`,
    core.user?.displayName ?? null, highest, now, userId);

  if (site) {
    insertRows(db, statements, 'sites', [{
      user_id: userId, name: site.name, description: site.description, slug: site.slug,
      background_image: site.backgroundImage, background_color: site.backgroundColor, font_color: site.fontColor,
      search_url_template: site.searchUrlTemplate, local_search_first: site.localSearchFirst,
      guest_access_enabled: site.guestAccessEnabled, guest_access_password_hash: site.guestAccessPasswordHash,
      settings_json: JSON.stringify(site.settings), created_at: now, updated_at: now,
    }], `ON CONFLICT(user_id) DO UPDATE SET name=excluded.name, description=excluded.description, slug=excluded.slug,
      background_image=excluded.background_image, background_color=excluded.background_color, font_color=excluded.font_color,
      search_url_template=excluded.search_url_template, local_search_first=excluded.local_search_first,
      guest_access_enabled=excluded.guest_access_enabled, guest_access_password_hash=excluded.guest_access_password_hash,
      settings_json=excluded.settings_json, updated_at=excluded.updated_at`);
  } else if (highest === 1) execute('DELETE FROM sites WHERE user_id = ?', userId);

  const spaceIds = new Map<number, number>();
  if (core.spaces) {
    const byOrdinal = new Map(previous.map(s => [Number(s.ordinal), Number(s.id)]));
    execute('DELETE FROM spaces WHERE user_id = ? AND ordinal NOT IN (SELECT value FROM json_each(?))',
      userId, JSON.stringify(spaces.map(s => s.ordinal)));
    execute('UPDATE spaces SET slug = CAST(ordinal AS TEXT), legacy_slug = NULL, is_default = 0, is_home = 0 WHERE user_id = ?', userId);
    insertRows(db, statements, 'spaces', spaces.map(s => {
      const spaceId = byOrdinal.get(s.ordinal) ?? next('spaces');
      spaceIds.set(s.id, spaceId);
      return {
        id: spaceId, user_id: userId, ordinal: s.ordinal, name: s.name, slug: s.slug, legacy_slug: s.legacySlug,
        visibility: s.visibility, listed: s.visibility !== 'private' && s.listed, is_default: s.isDefault, is_home: s.isHome,
        appearance_json: JSON.stringify(s.appearance), archived_at: s.archivedAt, created_at: now, updated_at: now,
      };
    }), `ON CONFLICT(user_id, ordinal) DO UPDATE SET name=excluded.name, slug=excluded.slug, legacy_slug=excluded.legacy_slug,
      visibility=excluded.visibility, listed=excluded.listed, is_default=excluded.is_default, is_home=excluded.is_home,
      appearance_json=excluded.appearance_json, archived_at=excluded.archived_at, updated_at=excluded.updated_at`);
  }

  const folderIds = new Map(core.folders.map(f => [f.id, next('folders')]));
  const folderSpaces = new Map(core.folders.map(f => [f.id, core.spaces ? spaceIds.get(f.spaceId!)! : Number(previous[0].id)]));
  // Parent-first order is needed when a hierarchy spans multiple INSERT statements.
  const children = new Map<number, Core['folders']>();
  const ordered = core.folders.filter(f => f.parentId == null);
  for (const folder of core.folders) {
    if (folder.parentId == null) continue;
    if (!children.has(folder.parentId)) children.set(folder.parentId, []);
    children.get(folder.parentId)!.push(folder);
  }
  for (const f of ordered) for (const child of children.get(f.id) ?? []) ordered.push(child);
  insertRows(db, statements, 'folders', ordered.map(f => ({
    id: folderIds.get(f.id), user_id: userId, space_id: folderSpaces.get(f.id),
    parent_id: f.parentId == null ? null : folderIds.get(f.parentId), name: f.name, icon: f.icon,
    description: f.description, sort_order: f.sortOrder, password_hash: f.passwordHash, password_hint: f.passwordHint,
    visibility: f.visibility, is_inbox: f.isInbox, created_at: now, updated_at: now,
  })));
  const readColumns = columns.results.some(c => c.name === 'read_later_at') && columns.results.some(c => c.name === 'read_at');
  if (!readColumns && core.links.some(l => l.readLaterAt || l.readAt)) {
    throw httpError(409, 'This D1 schema does not support read-later timestamps');
  }
  const links = core.links.map(l => {
    const tags = normalizeTags(l.tags);
    return {
      id: next('links'), user_id: userId, space_id: folderSpaces.get(l.folderId), folder_id: folderIds.get(l.folderId),
      name: l.name, url: l.url, url_normalized: l.url.toLowerCase(), icon: l.icon, description: l.description,
      sort_order: l.sortOrder, health_check_enabled: l.healthCheckEnabled, health_status: l.healthStatus,
      health_status_code: l.healthStatusCode ?? null, health_reason: l.healthReason, health_final_url: l.healthFinalUrl,
      health_checked_at: l.healthCheckedAt, click_count: l.clickCount, last_clicked_at: l.lastClickedAt,
      ...(readColumns ? { read_later_at: l.readLaterAt, read_at: l.readAt } : {}),
      tags_json: JSON.stringify(tags), search_text: buildSearchText({ ...l, tags }), created_at: now, updated_at: now,
    };
  });
  insertRows(db, statements, 'links', links);
  insertRows(db, statements, 'links_fts', links.map(link => ({
    link_id: link.id, user_id: userId, space_id: link.space_id, tokens: tokenizeForCjkFts(link.search_text),
  })));
  insertRows(db, statements, 'folder_shares', core.folderShares.map(s => ({
    user_id: userId, space_id: spaceIds.get(s.spaceId), folder_id: folderIds.get(s.folderId),
    token_hash: s.tokenHash, token_encrypted: s.tokenEncrypted, expires_at: s.expiresAt,
    view_count: s.viewCount, last_viewed_at: s.lastViewedAt, created_at: now,
  })));
  insertRows(db, statements, 'trash_items', core.trashItems.map(item => ({
    id: randomUUID(), user_id: userId, space_id: spaceIds.get(item.spaceId), kind: item.kind,
    entity_id: item.entityId, label: item.label, deleted_at: item.deletedAt || now,
    payload_json: remapPayload(item, userId, spaceIds.get(item.spaceId)!, folderIds),
  })));

  try { await db.batch(statements); }
  catch (error) {
    if (/unique constraint|malformed JSON/i.test(String(error))) throw httpError(409, 'NoNo restore conflict, check the snapshot and retry');
    throw error;
  }
}

export function createD1NonoBackupAdapter(getDb: () => D1Database): BackupModuleAdapter {
  return {
    module: 'nono', extension: 'json', contentType: 'application/json',
    export: userId => exportCore(getDb(), userId),
    async validate(body) { parseCore(body); },
    async restore(userId, body) { await restoreCore(getDb(), userId, parseCore(body)); },
  };
}
