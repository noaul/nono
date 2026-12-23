import {
  assertAdminSurvives,
  assertUserManagement,
  computeAccess,
  CUSTOM_SPACE_SLUG_PATTERN,
  defaultAccessPolicy,
  effectivePlatformPermissions,
  validateUsername,
  type AccessPolicy,
  type BusinessPermission,
  type GroupMembership,
  type Membership,
  type PlatformPermission,
  type PolicyUser,
  type Quotas,
  type Rules,
} from './access-policy.js';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './crypto.js';
import { buildFtsMatchQuery, buildSearchText, escapeSqlLike, tokenizeForCjkFts } from './search.js';

export interface Env {
  DB: D1Database;
}

interface UserDbRow {
  id: number;
  username: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: 'user' | 'admin';
  is_owner: number;
  status: 'active' | 'disabled';
  membership: Membership;
  vip_expires_at: string | null;
  platform_permissions_json: string;
  group_memberships_json: string;
  business_rules_json: string;
  quota_overrides_json: string;
  created_at: string;
  updated_at: string;
}

interface SpaceDbRow {
  id: number;
  user_id: number;
  ordinal: number;
  slug: string;
  legacy_slug: string | null;
  name: string;
  visibility: 'legacy' | 'private' | 'public';
  listed: number;
  is_default: number;
  is_home: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface FolderDbRow {
  id: number;
  user_id: number;
  space_id: number;
  parent_id: number | null;
  name: string;
  description: string | null;
  sort_order: number;
  visibility: 'inherited' | 'private' | 'public';
  is_inbox: number;
  password_hash: string | null;
  created_at: string;
  updated_at: string;
}

interface LinkDbRow {
  id: number;
  user_id: number;
  space_id: number;
  folder_id: number;
  name: string;
  url: string;
  url_normalized: string;
  description: string | null;
  tags_json: string;
  search_text: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface SpaceTokenDbRow {
  id: number;
  user_id: number;
  space_id: number;
  token_prefix: string;
  name: string;
  scopes_json: string;
  revoked_at: string | null;
  expires_at: string | null;
  created_at: string;
}

interface AuthContext {
  kind: 'session' | 'token';
  user: PolicyUser;
  sessionId?: string;
  tokenSpaceId?: number;
  tokenScopes?: string[];
}

const SESSION_COOKIE = 'nono_worker_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ALLOWED_TOKEN_SCOPES = new Set(['bookmarks:read', 'bookmarks:write', 'bookmarks:organize']);

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, no-cache, must-revalidate',
      ...extraHeaders,
    },
  });
}

function errorJson(status: number, error: string, code?: string): Response {
  return json({ error, ...(code ? { code } : {}) }, status);
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToPolicyUser(row: UserDbRow): PolicyUser {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isOwner: Boolean(row.is_owner),
    status: row.status,
    membership: row.membership,
    vipExpiresAt: row.vip_expires_at,
    platformPermissions: parseJson<PlatformPermission[]>(row.platform_permissions_json, []),
    groupMemberships: parseJson<GroupMembership[]>(row.group_memberships_json, []),
    businessRules: parseJson<Rules>(row.business_rules_json, {}),
    quotaOverrides: parseJson<Quotas>(row.quota_overrides_json, {}),
  };
}

function formatSpace(row: SpaceDbRow) {
  return {
    id: row.id,
    ordinal: row.ordinal,
    slug: row.slug,
    legacySlug: row.legacy_slug,
    name: row.name,
    visibility: row.visibility,
    listed: Boolean(row.listed),
    isDefault: Boolean(row.is_default),
    isHome: Boolean(row.is_home),
    archivedAt: row.archived_at,
  };
}

function formatFolder(row: FolderDbRow) {
  return {
    id: row.id,
    spaceId: row.space_id,
    parentId: row.parent_id,
    name: row.name,
    description: row.description,
    sortOrder: row.sort_order,
    visibility: row.visibility,
    isInbox: Boolean(row.is_inbox),
    hasPassword: Boolean(row.password_hash),
  };
}

function formatLink(row: LinkDbRow) {
  return {
    id: row.id,
    spaceId: row.space_id,
    folderId: row.folder_id,
    name: row.name,
    url: row.url,
    description: row.description,
    tags: parseJson<string[]>(row.tags_json, []),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((t) => String(t).trim()).filter(Boolean).slice(0, 20))];
}

function extractCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

async function ensureAppConfig(db: D1Database): Promise<{
  allowRegistration: boolean;
  initializedAt: string | null;
  accessPolicy: AccessPolicy;
}> {
  let row = await db
    .prepare('SELECT allow_registration, initialized_at, access_policy_json FROM app_config WHERE id = 1')
    .first<{ allow_registration: number; initialized_at: string | null; access_policy_json: string }>();

  if (!row) {
    const policy = defaultAccessPolicy();
    await db
      .prepare('INSERT OR IGNORE INTO app_config (id, allow_registration, initialized_at, access_policy_json) VALUES (1, 0, NULL, ?)')
      .bind(JSON.stringify(policy))
      .run();
    row = { allow_registration: 0, initialized_at: null, access_policy_json: JSON.stringify(policy) };
  }

  return {
    allowRegistration: Boolean(row.allow_registration),
    initializedAt: row.initialized_at,
    accessPolicy: parseJson<AccessPolicy>(row.access_policy_json, defaultAccessPolicy()),
  };
}

async function recordAudit(
  db: D1Database,
  actor: { id: number | null; username: string },
  action: string,
  resourceType: string,
  resourceId: string | null,
  result: 'success' | 'denied',
  statusCode: number,
) {
  await db
    .prepare(
      'INSERT INTO audit_logs (actor_user_id, actor_username, action, resource_type, resource_id, result, status_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(actor.id, actor.username, action, resourceType, resourceId, result, statusCode, new Date().toISOString())
    .run();
}

async function authenticateRequest(request: Request, db: D1Database): Promise<AuthContext | null> {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const rawToken = authHeader.slice(7).trim();
    if (!rawToken) return null;
    const tokenHash = await sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    const row = await db
      .prepare(
        `SELECT t.space_id, t.scopes_json, t.revoked_at, t.expires_at,
                u.*
           FROM space_tokens t
           JOIN users u ON u.id = t.user_id
          WHERE t.token_hash = ?`,
      )
      .bind(tokenHash)
      .first<UserDbRow & { space_id: number; scopes_json: string; revoked_at: string | null; expires_at: string | null }>();
    if (!row) return null;
    if (row.revoked_at || (row.expires_at && row.expires_at <= nowIso)) return null;
    if (row.status !== 'active') return null;
    return {
      kind: 'token',
      user: rowToPolicyUser(row),
      tokenSpaceId: row.space_id,
      tokenScopes: parseJson<string[]>(row.scopes_json, []),
    };
  }

  const cookieToken = extractCookie(request, SESSION_COOKIE);
  if (!cookieToken) return null;
  const tokenHash = await sha256Hex(cookieToken);
  const nowIso = new Date().toISOString();
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, u.*
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<UserDbRow & { session_id: string; expires_at: string }>();
  if (!row || row.expires_at <= nowIso || row.status !== 'active') return null;
  return {
    kind: 'session',
    user: rowToPolicyUser(row),
    sessionId: row.session_id,
  };
}

function requireBrowserSession(auth: AuthContext | null): Response | null {
  if (!auth) return errorJson(401, 'Authentication required', 'UNAUTHORIZED');
  if (auth.kind !== 'session') return errorJson(403, 'Browser session required', 'FORBIDDEN');
  return null;
}

function requirePlatformPermission(auth: AuthContext | null, permission?: PlatformPermission): Response | null {
  const sessionErr = requireBrowserSession(auth);
  if (sessionErr) return sessionErr;
  const perms = effectivePlatformPermissions(auth!.user);
  if (!perms.length || (permission && !perms.includes(permission))) {
    return errorJson(403, 'Platform administrator permission required', 'FORBIDDEN');
  }
  return null;
}

async function requireActiveSpace(
  db: D1Database,
  userId: number,
  spaceId: number,
  { allowArchived = false } = {},
): Promise<SpaceDbRow | null> {
  const space = await db
    .prepare('SELECT * FROM spaces WHERE id = ? AND user_id = ?')
    .bind(spaceId, userId)
    .first<SpaceDbRow>();
  if (!space) return null;
  if (!allowArchived && space.archived_at !== null) return null;
  return space;
}

async function ensureInboxFolder(db: D1Database, userId: number, spaceId: number): Promise<FolderDbRow> {
  const existing = await db
    .prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? AND is_inbox = 1')
    .bind(userId, spaceId)
    .first<FolderDbRow>();
  if (existing) return existing;

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO folders (user_id, space_id, parent_id, name, description, sort_order, visibility, is_inbox, created_at, updated_at)
       VALUES (?, ?, NULL, '收件箱', NULL, 0, 'private', 1, ?, ?)`,
    )
    .bind(userId, spaceId, now, now)
    .run();
  const created = await db
    .prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? AND is_inbox = 1')
    .bind(userId, spaceId)
    .first<FolderDbRow>();
  if (!created) throw new Error('Failed to create inbox folder');
  return created;
}

async function createBookmarkAtomic(
  db: D1Database,
  user: PolicyUser,
  policy: AccessPolicy,
  spaceId: number,
  input: { folderId?: number; name: string; url: string; description?: string | null; tags?: string[] },
): Promise<
  | { ok: true; outcome: 'created' | 'existing'; bookmark: ReturnType<typeof formatLink>; d1Meta: Record<string, unknown> }
  | { ok: false; status: number; error: string; code: string }
> {
  const access = computeAccess(user, policy);
  if (!access.permissions['bookmarks:write'].allowed) {
    return { ok: false, status: 403, error: 'Bookmark write permission denied', code: 'FORBIDDEN' };
  }
  const space = await requireActiveSpace(db, user.id, spaceId);
  if (!space) {
    return { ok: false, status: 404, error: 'Active space not found', code: 'SPACE_NOT_FOUND' };
  }

  const normalizedUrl = normalizeUrl(input.url);
  if (!normalizedUrl) {
    return { ok: false, status: 400, error: 'A valid http(s) URL is required', code: 'INVALID_URL' };
  }
  const urlKey = normalizedUrl.toLowerCase();

  // Check for existing duplicate URL within this space first (idempotent, never consumes quota).
  const existing = await db
    .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? AND url_normalized = ?')
    .bind(user.id, spaceId, urlKey)
    .first<LinkDbRow>();
  if (existing) {
    return { ok: true, outcome: 'existing', bookmark: formatLink(existing), d1Meta: { deduplicated: true } };
  }

  let folderId: number;
  if (input.folderId !== undefined && input.folderId !== null) {
    const folder = await db
      .prepare('SELECT id FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
      .bind(input.folderId, user.id, spaceId)
      .first<{ id: number }>();
    if (!folder) {
      return { ok: false, status: 404, error: 'Folder not found in target space', code: 'FOLDER_NOT_FOUND' };
    }
    folderId = folder.id;
  } else {
    const inbox = await ensureInboxFolder(db, user.id, spaceId);
    folderId = inbox.id;
  }

  const name = input.name.trim() || normalizedUrl;
  const description = input.description ? String(input.description).trim() : null;
  const tags = normalizeTags(input.tags);
  const searchText = buildSearchText({ name, url: normalizedUrl, description, tags });
  const now = new Date().toISOString();
  const limit = access.quotas.bookmarks.limit;

  // Atomic conditional insert: enforces per-space bookmark quota AND per-space URL uniqueness in one statement!
  let insertResult: D1Result<unknown>;
  try {
    insertResult = await db
      .prepare(
        `INSERT OR IGNORE INTO links (
           user_id, space_id, folder_id, name, url, url_normalized,
           description, tags_json, search_text, sort_order, created_at, updated_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?
         WHERE (SELECT COUNT(*) FROM links WHERE user_id = ? AND space_id = ?) < ?`,
      )
      .bind(
        user.id,
        spaceId,
        folderId,
        name,
        normalizedUrl,
        urlKey,
        description,
        JSON.stringify(tags),
        searchText,
        now,
        now,
        user.id,
        spaceId,
        limit,
      )
      .run();
  } catch (err) {
    return { ok: false, status: 500, error: (err as Error).message, code: 'DB_ERROR' };
  }

  if (!insertResult.meta.changes) {
    // Distinguish race-condition duplicate from quota exhaustion.
    const raced = await db
      .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? AND url_normalized = ?')
      .bind(user.id, spaceId, urlKey)
      .first<LinkDbRow>();
    if (raced) {
      return { ok: true, outcome: 'existing', bookmark: formatLink(raced), d1Meta: { deduplicated: true } };
    }
    return { ok: false, status: 409, error: `Quota exceeded: bookmarks (${limit})`, code: 'QUOTA_EXCEEDED' };
  }

  const created = await db
    .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? AND url_normalized = ?')
    .bind(user.id, spaceId, urlKey)
    .first<LinkDbRow>();
  if (!created) {
    return { ok: false, status: 500, error: 'Created bookmark could not be reloaded', code: 'DB_ERROR' };
  }

  const ftsTokens = tokenizeForCjkFts(searchText);
  await db
    .prepare('INSERT INTO links_fts (link_id, user_id, space_id, tokens) VALUES (?, ?, ?, ?)')
    .bind(created.id, user.id, spaceId, ftsTokens)
    .run();

  return {
    ok: true,
    outcome: 'created',
    bookmark: formatLink(created),
    d1Meta: {
      rowsRead: insertResult.meta.rows_read ?? null,
      rowsWritten: insertResult.meta.rows_written ?? null,
      durationMs: insertResult.meta.duration ?? null,
    },
  };
}

async function searchBookmarksInSpace(
  db: D1Database,
  userId: number,
  spaceId: number,
  rawQuery: string,
  limit = 50,
) {
  const { ftsQuery, terms } = buildFtsMatchQuery(rawQuery);
  if (!terms.length) return { items: [], d1Meta: { engine: 'empty' } };

  const safeLimit = Math.min(100, Math.max(1, limit));
  const likeClauses = terms.map(() => `l.search_text LIKE ? ESCAPE '\\'`).join(' AND ');
  const likeParams = terms.map((term) => `%${escapeSqlLike(term)}%`);

  if (ftsQuery) {
    const res = await db
      .prepare(
        `SELECT l.*
           FROM links_fts f
           JOIN links l ON l.id = f.link_id
          WHERE f.tokens MATCH ?
            AND f.user_id = ?
            AND f.space_id = ?
            AND l.user_id = ?
            AND l.space_id = ?
            AND ${likeClauses}
          ORDER BY l.sort_order DESC, l.id ASC
          LIMIT ?`,
      )
      .bind(ftsQuery, userId, spaceId, userId, spaceId, ...likeParams, safeLimit)
      .all<LinkDbRow>();
    return {
      items: (res.results ?? []).map(formatLink),
      d1Meta: {
        engine: 'fts5-cjk-bigram',
        rowsRead: res.meta.rows_read ?? null,
        durationMs: res.meta.duration ?? null,
      },
    };
  }

  const res = await db
    .prepare(
      `SELECT l.*
         FROM links l
        WHERE l.user_id = ?
          AND l.space_id = ?
          AND ${likeClauses}
        ORDER BY l.sort_order DESC, l.id ASC
        LIMIT ?`,
    )
    .bind(userId, spaceId, ...likeParams, safeLimit)
    .all<LinkDbRow>();
  return {
    items: (res.results ?? []).map(formatLink),
    d1Meta: {
      engine: 'like-fallback',
      rowsRead: res.meta.rows_read ?? null,
      durationMs: res.meta.duration ?? null,
    },
  };
}

function visiblePublicFolders(folders: FolderDbRow[], spaceVisibility: SpaceDbRow['visibility']): FolderDbRow[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const allowed = (folder: FolderDbRow) =>
    !folder.is_inbox &&
    !folder.password_hash &&
    folder.visibility !== 'private' &&
    (spaceVisibility === 'legacy' || folder.visibility === 'public');

  return folders.filter((folder) => {
    const seen = new Set<number>();
    for (let current: FolderDbRow | undefined = folder; current; ) {
      if (!allowed(current) || seen.has(current.id)) return false;
      if (current.parent_id == null) return true;
      seen.add(current.id);
      current = byId.get(current.parent_id);
    }
    return false;
  });
}

async function handlePublicNavigation(
  db: D1Database,
  viewer: PolicyUser | null,
  space: SpaceDbRow | null,
  ownerUsername: string,
): Promise<Response> {
  if (!space || space.archived_at !== null) {
    return errorJson(404, 'Not found', 'NOT_FOUND');
  }
  const isOwnerViewer = viewer?.id === space.user_id;
  if (!isOwnerViewer && space.visibility === 'private') {
    // Uniform 404: never leak space name, existence, or bookmark counts.
    return errorJson(404, 'Not found', 'NOT_FOUND');
  }

  const [allFolders, allLinks, userSpaces] = await Promise.all([
    db
      .prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC')
      .bind(space.user_id, space.id)
      .all<FolderDbRow>(),
    db
      .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC')
      .bind(space.user_id, space.id)
      .all<LinkDbRow>(),
    db
      .prepare('SELECT * FROM spaces WHERE user_id = ? AND archived_at IS NULL ORDER BY ordinal ASC')
      .bind(space.user_id)
      .all<SpaceDbRow>(),
  ]);

  const folders = isOwnerViewer
    ? (allFolders.results ?? [])
    : visiblePublicFolders(allFolders.results ?? [], space.visibility);
  const visibleFolderIds = new Set(folders.map((f) => f.id));
  const links = (allLinks.results ?? []).filter((l) => visibleFolderIds.has(l.folder_id));
  const listedSpaces = (userSpaces.results ?? []).filter(
    (s) => isOwnerViewer || (s.visibility !== 'private' && Boolean(s.listed)),
  );

  return json({
    owner: ownerUsername,
    space: formatSpace(space),
    spaces: listedSpaces.map(formatSpace),
    folders: folders.map(formatFolder),
    links: links.map(formatLink),
  });
}

async function handleMcp(request: Request, db: D1Database): Promise<Response> {
  if (request.method !== 'POST') {
    return errorJson(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
  }
  const auth = await authenticateRequest(request, db);
  if (!auth || auth.kind !== 'token' || !auth.tokenSpaceId) {
    return errorJson(401, 'Valid space-scoped Bearer token required', 'UNAUTHORIZED');
  }

  const config = await ensureAppConfig(db);
  const access = computeAccess(auth.user, config.accessPolicy);
  if (!access.permissions['mcp:access'].allowed) {
    return errorJson(403, 'MCP access is disabled for this account', 'MCP_FORBIDDEN');
  }

  const space = await requireActiveSpace(db, auth.user.id, auth.tokenSpaceId);
  if (!space) {
    return errorJson(403, 'Authorized space is archived or unavailable', 'SPACE_UNAVAILABLE');
  }

  const scopes = new Set(auth.tokenScopes ?? []);
  const body = await readBody(request);
  const rpcId = body.id ?? null;
  const method = String(body.method ?? '');

  if (method === 'initialize') {
    return json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'nono-worker-mcp', version: '0.1.0' },
        capabilities: { tools: {} },
        space: { id: space.id, slug: space.slug, name: space.name },
      },
    });
  }

  const allTools = [
    { name: 'nono_get_quota', scope: 'bookmarks:read', description: 'Get bookmark/folder quota for the authorized space' },
    { name: 'nono_list_folders', scope: 'bookmarks:read', description: 'List folders in the authorized space' },
    { name: 'nono_list_bookmarks', scope: 'bookmarks:read', description: 'List bookmarks in the authorized space' },
    { name: 'nono_search_bookmarks', scope: 'bookmarks:read', description: 'Search bookmarks (CJK & English) in the authorized space' },
    { name: 'nono_find_duplicates', scope: 'bookmarks:read', description: 'Find duplicate URL groups in the authorized space' },
    { name: 'nono_create_bookmark', scope: 'bookmarks:write', description: 'Create a bookmark in the authorized space' },
    { name: 'nono_move_bookmarks', scope: 'bookmarks:organize', description: 'Move bookmarks to another folder inside the authorized space' },
  ];

  if (method === 'tools/list') {
    return json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        tools: allTools
          .filter((tool) => scopes.has(tool.scope))
          .map(({ name, description }) => ({ name, description })),
      },
    });
  }

  if (method === 'tools/call') {
    const params = (body.params && typeof body.params === 'object' ? body.params : {}) as Record<string, unknown>;
    const toolName = String(params.name ?? '');
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;

    // Identity and space MUST NEVER come from tool arguments.
    if ('userId' in args || 'spaceId' in args || 'role' in args) {
      return json(
        { jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: 'Identity and space parameters are forbidden in MCP tool arguments' } },
        400,
      );
    }

    const tool = allTools.find((t) => t.name === toolName);
    if (!tool) {
      return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32601, message: `Unknown tool: ${toolName}` } }, 404);
    }
    if (!scopes.has(tool.scope)) {
      return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: `Missing required scope: ${tool.scope}` } }, 403);
    }

    if (toolName === 'nono_get_quota') {
      const [bookmarksCount, foldersCount] = await Promise.all([
        db.prepare('SELECT COUNT(*) AS c FROM links WHERE user_id = ? AND space_id = ?').bind(auth.user.id, space.id).first<{ c: number }>(),
        db.prepare('SELECT COUNT(*) AS c FROM folders WHERE user_id = ? AND space_id = ?').bind(auth.user.id, space.id).first<{ c: number }>(),
      ]);
      return json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          spaceId: space.id,
          bookmarks: { used: bookmarksCount?.c ?? 0, limit: access.quotas.bookmarks.limit },
          folders: { used: foldersCount?.c ?? 0, limit: access.quotas.folders.limit },
        },
      });
    }

    if (toolName === 'nono_list_folders') {
      const folders = await db
        .prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? AND password_hash IS NULL ORDER BY sort_order DESC, id ASC')
        .bind(auth.user.id, space.id)
        .all<FolderDbRow>();
      return json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { spaceId: space.id, folders: (folders.results ?? []).map(formatFolder) },
      });
    }

    if (toolName === 'nono_list_bookmarks') {
      const links = await db
        .prepare(
          `SELECT l.* FROM links l JOIN folders f ON f.id = l.folder_id
            WHERE l.user_id = ? AND l.space_id = ? AND f.password_hash IS NULL
            ORDER BY l.sort_order DESC, l.id ASC LIMIT 100`,
        )
        .bind(auth.user.id, space.id)
        .all<LinkDbRow>();
      return json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { spaceId: space.id, bookmarks: (links.results ?? []).map(formatLink) },
      });
    }

    if (toolName === 'nono_search_bookmarks') {
      const q = String(args.query ?? '');
      const found = await searchBookmarksInSpace(db, auth.user.id, space.id, q, 50);
      return json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { spaceId: space.id, bookmarks: found.items, d1Meta: found.d1Meta },
      });
    }

    if (toolName === 'nono_find_duplicates') {
      const rows = await db
        .prepare('SELECT url_normalized, COUNT(*) AS c FROM links WHERE user_id = ? AND space_id = ? GROUP BY url_normalized HAVING COUNT(*) > 1')
        .bind(auth.user.id, space.id)
        .all<{ url_normalized: string; c: number }>();
      return json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { spaceId: space.id, duplicateGroups: rows.results ?? [] },
      });
    }

    if (toolName === 'nono_create_bookmark') {
      const folderId = args.folderId !== undefined && args.folderId !== null ? Number(args.folderId) : undefined;
      if (folderId !== undefined) {
        // First edition forbids MCP from writing into public folders directly.
        const folder = await db
          .prepare('SELECT visibility FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
          .bind(folderId, auth.user.id, space.id)
          .first<{ visibility: string }>();
        if (!folder) return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32004, message: 'Folder not found in authorized space' } }, 404);
        if (folder.visibility === 'public') {
          return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'MCP cannot write directly into public folders' } }, 403);
        }
      }
      const created = await createBookmarkAtomic(db, auth.user, config.accessPolicy, space.id, {
        folderId,
        name: String(args.name ?? ''),
        url: String(args.url ?? ''),
        description: args.description ? String(args.description) : null,
        tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
      });
      if (!created.ok) {
        return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32000, message: created.error } }, created.status);
      }
      return json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { spaceId: space.id, outcome: created.outcome, bookmark: created.bookmark },
      });
    }

    if (toolName === 'nono_move_bookmarks') {
      const ids = Array.isArray(args.bookmarkIds) ? args.bookmarkIds.map(Number).filter(Number.isSafeInteger) : [];
      const targetFolderId = Number(args.targetFolderId);
      if (!ids.length || !Number.isSafeInteger(targetFolderId)) {
        return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: 'bookmarkIds and targetFolderId are required' } }, 400);
      }
      const targetFolder = await db
        .prepare('SELECT id, visibility FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(targetFolderId, auth.user.id, space.id)
        .first<{ id: number; visibility: string }>();
      if (!targetFolder) {
        return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32004, message: 'Target folder not found in authorized space' } }, 404);
      }
      if (targetFolder.visibility === 'public') {
        return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'MCP cannot move bookmarks into public folders' } }, 403);
      }
      const placeholders = ids.map(() => '?').join(', ');
      const owned = await db
        .prepare(`SELECT id FROM links WHERE user_id = ? AND space_id = ? AND id IN (${placeholders})`)
        .bind(auth.user.id, space.id, ...ids)
        .all<{ id: number }>();
      if ((owned.results?.length ?? 0) !== new Set(ids).size) {
        return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32004, message: 'One or more bookmarks do not belong to the authorized space' } }, 404);
      }
      await db
        .prepare(`UPDATE links SET folder_id = ?, updated_at = ? WHERE user_id = ? AND space_id = ? AND id IN (${placeholders})`)
        .bind(targetFolder.id, new Date().toISOString(), auth.user.id, space.id, ...ids)
        .run();
      return json({ jsonrpc: '2.0', id: rpcId, result: { spaceId: space.id, moved: new Set(ids).size } });
    }
  }

  return json({ jsonrpc: '2.0', id: rpcId, error: { code: -32601, message: 'Unsupported MCP method' } }, 400);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const db = env.DB;

    // 1. Health check
    if (method === 'GET' && pathname === '/api/health') {
      const ping = await db.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      return json({ status: ping?.ok === 1 ? 'ok' : 'degraded', runtime: 'cloudflare-workers-d1' });
    }

    // 2. MCP endpoint (independent Bearer token auth, never falls back to HTML)
    if (pathname === '/mcp') {
      return handleMcp(request, db);
    }

    // 3. Auth endpoints
    if (method === 'POST' && pathname === '/api/auth/setup') {
      const config = await ensureAppConfig(db);
      if (config.initializedAt) {
        return errorJson(409, 'Already initialized', 'ALREADY_INITIALIZED');
      }
      const body = await readBody(request);
      const username = validateUsername(String(body.username ?? ''));
      const email = String(body.email ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      const displayName = String(body.displayName ?? username ?? '').trim();
      if (!username || !email.includes('@') || password.length < 8) {
        return errorJson(400, 'Valid username, email, and password (min 8 chars) required', 'INVALID_INPUT');
      }
      const now = new Date().toISOString();
      // Atomic claim of initialization
      const claimed = await db
        .prepare('UPDATE app_config SET initialized_at = ? WHERE id = 1 AND initialized_at IS NULL')
        .bind(now)
        .run();
      if (!claimed.meta.changes) {
        return errorJson(409, 'Already initialized', 'ALREADY_INITIALIZED');
      }
      const passwordHash = await hashPassword(password);
      const userRes = await db
        .prepare(
          `INSERT INTO users (username, email, display_name, password_hash, role, is_owner, status, membership, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'admin', 1, 'active', 'vip', ?, ?)`,
        )
        .bind(username, email, displayName || username, passwordHash, now, now)
        .run();
      const userId = Number(userRes.meta.last_row_id);
      await db
        .prepare(
          `INSERT INTO spaces (user_id, ordinal, slug, name, visibility, listed, is_default, is_home, created_at, updated_at)
           VALUES (?, 1, '1', ?, 'legacy', 1, 1, 1, ?, ?)`,
        )
        .bind(userId, displayName || username, now, now)
        .run();

      const rawSession = randomToken(32);
      const tokenHash = await sha256Hex(rawSession);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      await db
        .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(randomToken(16), userId, tokenHash, expiresAt, now)
        .run();

      await recordAudit(db, { id: userId, username }, 'auth.setup', 'user', String(userId), 'success', 201);
      return json(
        { user: { id: userId, username, email, displayName: displayName || username, role: 'admin', isOwner: true } },
        201,
        { 'set-cookie': `${SESSION_COOKIE}=${rawSession}; HttpOnly; SameSite=Lax; Path=/` },
      );
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      const config = await ensureAppConfig(db);
      if (!config.initializedAt || !config.allowRegistration) {
        return errorJson(403, 'Registration is closed', 'REGISTRATION_CLOSED');
      }
      const body = await readBody(request);
      const username = validateUsername(String(body.username ?? ''));
      const email = String(body.email ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      const displayName = String(body.displayName ?? username ?? '').trim();
      if (!username) {
        return errorJson(400, 'Invalid or reserved username', 'INVALID_USERNAME');
      }
      if (!email.includes('@') || password.length < 8) {
        return errorJson(400, 'Valid email and password (min 8 chars) required', 'INVALID_INPUT');
      }
      const legacyConflict = await db
        .prepare('SELECT id FROM spaces WHERE legacy_slug = ? COLLATE NOCASE')
        .bind(username)
        .first<{ id: number }>();
      if (legacyConflict) {
        return errorJson(409, 'Username conflicts with an existing space address', 'CONFLICT');
      }
      const now = new Date().toISOString();
      const passwordHash = await hashPassword(password);
      let userId: number;
      try {
        const res = await db
          .prepare(
            `INSERT INTO users (username, email, display_name, password_hash, role, is_owner, status, membership, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'user', 0, 'active', 'standard', ?, ?)`,
          )
          .bind(username, email, displayName || username, passwordHash, now, now)
          .run();
        userId = Number(res.meta.last_row_id);
      } catch {
        return errorJson(409, 'Username or email already exists', 'CONFLICT');
      }

      // Blank private default space (no pre-seeded folders or bookmarks).
      await db
        .prepare(
          `INSERT INTO spaces (user_id, ordinal, slug, name, visibility, listed, is_default, is_home, created_at, updated_at)
           VALUES (?, 1, '1', ?, 'private', 0, 1, 0, ?, ?)`,
        )
        .bind(userId, displayName || username, now, now)
        .run();

      await recordAudit(db, { id: userId, username }, 'auth.register', 'user', String(userId), 'success', 201);
      return json({ user: { id: userId, username, email, displayName: displayName || username, role: 'user' } }, 201);
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readBody(request);
      const identifier = String(body.username ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      if (!identifier || !password) return errorJson(400, 'Username and password required', 'INVALID_INPUT');
      const row = await db
        .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE')
        .bind(identifier, identifier)
        .first<UserDbRow>();
      if (!row || row.status !== 'active' || !(await verifyPassword(password, row.password_hash))) {
        return errorJson(401, 'Invalid credentials', 'UNAUTHORIZED');
      }
      const rawSession = randomToken(32);
      const tokenHash = await sha256Hex(rawSession);
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      await db
        .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(randomToken(16), row.id, tokenHash, expiresAt, now)
        .run();
      return json(
        { user: { id: row.id, username: row.username, displayName: row.display_name, role: row.role, isOwner: Boolean(row.is_owner) } },
        200,
        { 'set-cookie': `${SESSION_COOKIE}=${rawSession}; HttpOnly; SameSite=Lax; Path=/` },
      );
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const auth = await authenticateRequest(request, db);
      if (auth?.kind === 'session' && auth.sessionId) {
        await db.prepare('DELETE FROM sessions WHERE id = ?').bind(auth.sessionId).run();
      }
      return json({ ok: true }, 200, { 'set-cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const config = await ensureAppConfig(db);
      const auth = await authenticateRequest(request, db);
      if (!auth) {
        return json({ authenticated: false, registrationOpen: Boolean(config.initializedAt && config.allowRegistration) });
      }
      const access = computeAccess(auth.user, config.accessPolicy);
      return json({
        authenticated: true,
        registrationOpen: Boolean(config.initializedAt && config.allowRegistration),
        user: {
          id: auth.user.id,
          username: auth.user.username,
          email: auth.user.email,
          displayName: auth.user.displayName,
          role: auth.user.role,
          isOwner: auth.user.isOwner,
          status: auth.user.status,
          membership: access.membership,
          platformPermissions: access.platformPermissions,
        },
        access,
      });
    }

    // 4. Platform Admin Console (`/api/admin/*`) — browser session + explicit platform permission ONLY
    if (pathname.startsWith('/api/admin/')) {
      const auth = await authenticateRequest(request, db);

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const denied = requirePlatformPermission(auth, 'users:read');
        if (denied) return denied;
        const [usersCount, spacesCount, linksCount] = await Promise.all([
          db.prepare('SELECT COUNT(*) AS c FROM users').first<{ c: number }>(),
          db.prepare('SELECT COUNT(*) AS c FROM spaces WHERE archived_at IS NULL').first<{ c: number }>(),
          db.prepare('SELECT COUNT(*) AS c FROM links').first<{ c: number }>(),
        ]);
        return json({ users: usersCount?.c ?? 0, activeSpaces: spacesCount?.c ?? 0, bookmarks: linksCount?.c ?? 0 });
      }

      if (method === 'GET' && pathname === '/api/admin/users') {
        const denied = requirePlatformPermission(auth, 'users:read');
        if (denied) return denied;
        const rows = await db.prepare('SELECT * FROM users ORDER BY id ASC').all<UserDbRow>();
        return json({
          users: (rows.results ?? []).map((row) => {
            const u = rowToPolicyUser(row);
            return {
              id: u.id,
              username: u.username,
              email: u.email,
              displayName: u.displayName,
              role: u.role,
              isOwner: u.isOwner,
              status: u.status,
              membership: u.membership,
              platformPermissions: effectivePlatformPermissions(u),
            };
          }),
        });
      }

      const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
      if (method === 'PATCH' && adminUserMatch) {
        const denied = requirePlatformPermission(auth, 'users:manage');
        if (denied) return denied;
        const targetId = Number(adminUserMatch[1]);
        const targetRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first<UserDbRow>();
        if (!targetRow) return errorJson(404, 'User not found', 'NOT_FOUND');
        const target = rowToPolicyUser(targetRow);
        const body = await readBody(request);
        const patchKeys = Object.keys(body);

        const permError = assertUserManagement(auth!.user, target, patchKeys);
        if (permError) {
          await recordAudit(db, { id: auth!.user.id, username: auth!.user.username }, 'admin.user.update', 'user', String(targetId), 'denied', 403);
          return errorJson(403, permError, 'FORBIDDEN');
        }

        const nextRole = (body.role === 'admin' || body.role === 'user' ? body.role : target.role) as 'user' | 'admin';
        const nextStatus = (body.status === 'active' || body.status === 'disabled' ? body.status : target.status) as 'active' | 'disabled';
        const activeAdmins = await db
          .prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'`)
          .first<{ c: number }>();
        const surviveError = assertAdminSurvives(target, nextRole, nextStatus, activeAdmins?.c ?? 0);
        if (surviveError) return errorJson(409, surviveError, 'CONFLICT');

        const nextDisplayName = typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim() : target.displayName;
        const nextMembership: Membership = body.membership === 'vip' || body.membership === 'standard' ? body.membership : target.membership;
        const nextPlatformPerms = Array.isArray(body.platformPermissions) ? body.platformPermissions : target.platformPermissions;
        const nextGroups = Array.isArray(body.groupMemberships) ? body.groupMemberships : target.groupMemberships;
        const nextRules = body.businessRules && typeof body.businessRules === 'object' ? body.businessRules : target.businessRules;
        const nextQuotas = body.quotaOverrides && typeof body.quotaOverrides === 'object' ? body.quotaOverrides : target.quotaOverrides;
        const now = new Date().toISOString();

        await db
          .prepare(
            `UPDATE users
                SET display_name = ?, role = ?, status = ?, membership = ?,
                    platform_permissions_json = ?, group_memberships_json = ?,
                    business_rules_json = ?, quota_overrides_json = ?, updated_at = ?
              WHERE id = ?`,
          )
          .bind(
            nextDisplayName,
            nextRole,
            nextStatus,
            nextMembership,
            JSON.stringify(nextPlatformPerms),
            JSON.stringify(nextGroups),
            JSON.stringify(nextRules),
            JSON.stringify(nextQuotas),
            now,
            targetId,
          )
          .run();

        // Disabling a user immediately revokes all active browser sessions and space tokens.
        if (nextStatus === 'disabled') {
          await db.batch([
            db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId),
            db.prepare('UPDATE space_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(now, targetId),
          ]);
        }

        await recordAudit(db, { id: auth!.user.id, username: auth!.user.username }, 'admin.user.update', 'user', String(targetId), 'success', 200);
        return json({ updated: true, id: targetId, role: nextRole, status: nextStatus, membership: nextMembership });
      }

      if (method === 'PUT' && pathname === '/api/admin/registration') {
        const sessionErr = requireBrowserSession(auth);
        if (sessionErr) return sessionErr;
        if (!auth!.user.isOwner) return errorJson(403, 'Owner access required', 'FORBIDDEN');
        const body = await readBody(request);
        const allow = body.allowRegistration ? 1 : 0;
        await ensureAppConfig(db);
        await db.prepare('UPDATE app_config SET allow_registration = ? WHERE id = 1').bind(allow).run();
        await recordAudit(db, { id: auth!.user.id, username: auth!.user.username }, 'admin.registration.update', 'config', '1', 'success', 200);
        return json({ allowRegistration: Boolean(allow) });
      }

      if (method === 'PUT' && pathname === '/api/admin/access-policy') {
        const sessionErr = requireBrowserSession(auth);
        if (sessionErr) return sessionErr;
        if (!auth!.user.isOwner) return errorJson(403, 'Owner access required', 'FORBIDDEN');
        const body = await readBody(request);
        const current = (await ensureAppConfig(db)).accessPolicy;
        const nextPolicy: AccessPolicy = {
          groups: Array.isArray(body.groups) ? (body.groups as AccessPolicy['groups']) : current.groups,
          plans: body.plans && typeof body.plans === 'object' ? (body.plans as AccessPolicy['plans']) : current.plans,
          disabledBusinessPermissions: Array.isArray(body.disabledBusinessPermissions)
            ? (body.disabledBusinessPermissions as BusinessPermission[])
            : current.disabledBusinessPermissions,
        };
        await db.prepare('UPDATE app_config SET access_policy_json = ? WHERE id = 1').bind(JSON.stringify(nextPolicy)).run();
        return json({ accessPolicy: nextPolicy });
      }

      if (method === 'GET' && pathname === '/api/admin/audit') {
        const denied = requirePlatformPermission(auth, 'audit:read');
        if (denied) return denied;
        const rows = await db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all();
        return json({ items: rows.results ?? [] });
      }

      return errorJson(404, 'Admin route not found', 'NOT_FOUND');
    }

    // 5. Personal Dashboard (`/api/dashboard/*`) — browser session scoped to authenticated owner
    if (pathname.startsWith('/api/dashboard/')) {
      const auth = await authenticateRequest(request, db);
      const sessionErr = requireBrowserSession(auth);
      if (sessionErr) return sessionErr;
      const user = auth!.user;
      const config = await ensureAppConfig(db);
      const access = computeAccess(user, config.accessPolicy);

      if (method === 'GET' && pathname === '/api/dashboard/spaces') {
        const rows = await db.prepare('SELECT * FROM spaces WHERE user_id = ? ORDER BY ordinal ASC').bind(user.id).all<SpaceDbRow>();
        return json({ spaces: (rows.results ?? []).map(formatSpace) });
      }

      if (method === 'POST' && pathname === '/api/dashboard/spaces') {
        const body = await readBody(request);
        const name = String(body.name ?? '').trim();
        if (!name) return errorJson(400, 'Space name is required', 'INVALID_INPUT');
        const customSlug = body.slug !== undefined && body.slug !== null && String(body.slug).trim() !== ''
          ? String(body.slug).trim().toLowerCase()
          : null;
        if (customSlug && !CUSTOM_SPACE_SLUG_PATTERN.test(customSlug)) {
          return errorJson(400, 'Invalid space slug (must start with a-z)', 'INVALID_SLUG');
        }
        const last = await db
          .prepare('SELECT COALESCE(MAX(ordinal), 0) AS max_ord FROM spaces WHERE user_id = ?')
          .bind(user.id)
          .first<{ max_ord: number }>();
        const ordinal = (last?.max_ord ?? 0) + 1;
        const slug = customSlug ?? String(ordinal);
        const now = new Date().toISOString();
        const limit = access.quotas.spaces.limit;

        try {
          const res = await db
            .prepare(
              `INSERT INTO spaces (user_id, ordinal, slug, name, visibility, listed, is_default, is_home, created_at, updated_at)
               SELECT ?, ?, ?, ?, 'private', 0, 0, 0, ?, ?
               WHERE (SELECT COUNT(*) FROM spaces WHERE user_id = ? AND archived_at IS NULL) < ?`,
            )
            .bind(user.id, ordinal, slug, name, now, now, user.id, limit)
            .run();
          if (!res.meta.changes) {
            return errorJson(409, `Quota exceeded: spaces (${limit})`, 'QUOTA_EXCEEDED');
          }
          const created = await db
            .prepare('SELECT * FROM spaces WHERE id = ?')
            .bind(Number(res.meta.last_row_id))
            .first<SpaceDbRow>();
          return json({ space: formatSpace(created!) }, 201);
        } catch {
          return errorJson(409, 'Space address is already in use', 'CONFLICT');
        }
      }

      const spaceMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)$/);
      if (method === 'PATCH' && spaceMatch) {
        const spaceId = Number(spaceMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId, { allowArchived: true });
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');
        const body = await readBody(request);
        if (body.makeHome && !user.isOwner) {
          return errorJson(403, 'Only the site owner can set the homepage', 'FORBIDDEN');
        }
        if (body.archived === true && (space.is_default || space.is_home || body.makeDefault || body.makeHome)) {
          return errorJson(409, 'Change default or homepage before archiving this space', 'CONFLICT');
        }
        const now = new Date().toISOString();
        if (body.makeDefault && !space.is_default) {
          await db.prepare('UPDATE spaces SET is_default = 0 WHERE user_id = ? AND is_default = 1').bind(user.id).run();
        }
        if (body.makeHome && !space.is_home) {
          await db.prepare('UPDATE spaces SET is_home = 0 WHERE is_home = 1').run();
        }
        const nextVisibility =
          body.visibility === 'public' || body.visibility === 'private' ? body.visibility : space.visibility;
        const nextListed = nextVisibility !== 'private' && (body.listed !== undefined ? Boolean(body.listed) : Boolean(space.listed));
        const nextArchived = body.archived === true ? now : body.archived === false ? null : space.archived_at;
        await db
          .prepare(
            `UPDATE spaces
                SET name = ?, visibility = ?, listed = ?, is_default = ?, is_home = ?, archived_at = ?, updated_at = ?
              WHERE id = ? AND user_id = ?`,
          )
          .bind(
            typeof body.name === 'string' && body.name.trim() ? body.name.trim() : space.name,
            nextVisibility,
            nextListed ? 1 : 0,
            body.makeDefault ? 1 : space.is_default,
            body.makeHome ? 1 : space.is_home,
            nextArchived,
            now,
            space.id,
            user.id,
          )
          .run();
        const updated = await db.prepare('SELECT * FROM spaces WHERE id = ?').bind(space.id).first<SpaceDbRow>();
        return json({ space: formatSpace(updated!) });
      }

      const foldersMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)\/folders$/);
      if (foldersMatch) {
        const spaceId = Number(foldersMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId);
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');

        if (method === 'GET') {
          const rows = await db
            .prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC')
            .bind(user.id, spaceId)
            .all<FolderDbRow>();
          return json({ folders: (rows.results ?? []).map(formatFolder) });
        }
        if (method === 'POST') {
          const body = await readBody(request);
          const name = String(body.name ?? '').trim();
          if (!name) return errorJson(400, 'Folder name is required', 'INVALID_INPUT');
          const parentId = body.parentId != null ? Number(body.parentId) : null;
          if (parentId !== null) {
            const parent = await db
              .prepare('SELECT id FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
              .bind(parentId, user.id, spaceId)
              .first<{ id: number }>();
            if (!parent) return errorJson(404, 'Parent folder not found in target space', 'NOT_FOUND');
          }
          const visibility =
            body.visibility === 'public' || body.visibility === 'private' || body.visibility === 'inherited'
              ? body.visibility
              : 'inherited';
          const now = new Date().toISOString();
          const limit = access.quotas.folders.limit;
          const res = await db
            .prepare(
              `INSERT INTO folders (user_id, space_id, parent_id, name, description, sort_order, visibility, is_inbox, created_at, updated_at)
               SELECT ?, ?, ?, ?, ?, 0, ?, 0, ?, ?
               WHERE (SELECT COUNT(*) FROM folders WHERE user_id = ? AND space_id = ?) < ?`,
            )
            .bind(user.id, spaceId, parentId, name, body.description ? String(body.description) : null, visibility, now, now, user.id, spaceId, limit)
            .run();
          if (!res.meta.changes) return errorJson(409, `Quota exceeded: folders (${limit})`, 'QUOTA_EXCEEDED');
          const created = await db.prepare('SELECT * FROM folders WHERE id = ?').bind(Number(res.meta.last_row_id)).first<FolderDbRow>();
          return json({ folder: formatFolder(created!) }, 201);
        }
      }

      const bookmarksMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)\/bookmarks$/);
      if (bookmarksMatch) {
        const spaceId = Number(bookmarksMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId);
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');

        if (method === 'GET') {
          const rows = await db
            .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC')
            .bind(user.id, spaceId)
            .all<LinkDbRow>();
          return json({ bookmarks: (rows.results ?? []).map(formatLink) });
        }
        if (method === 'POST') {
          const body = await readBody(request);
          const created = await createBookmarkAtomic(db, user, config.accessPolicy, spaceId, {
            folderId: body.folderId != null ? Number(body.folderId) : undefined,
            name: String(body.name ?? ''),
            url: String(body.url ?? ''),
            description: body.description ? String(body.description) : null,
            tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
          });
          if (!created.ok) return errorJson(created.status, created.error, created.code);
          return json({ outcome: created.outcome, bookmark: created.bookmark, d1Meta: created.d1Meta }, created.outcome === 'created' ? 201 : 200);
        }
      }

      const moveMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)\/bookmarks\/move$/);
      if (method === 'POST' && moveMatch) {
        const spaceId = Number(moveMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId);
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');
        const body = await readBody(request);
        const ids = Array.isArray(body.bookmarkIds) ? body.bookmarkIds.map(Number).filter(Number.isSafeInteger) : [];
        const targetFolderId = Number(body.targetFolderId);
        if (!ids.length || !Number.isSafeInteger(targetFolderId)) {
          return errorJson(400, 'bookmarkIds and targetFolderId are required', 'INVALID_INPUT');
        }
        const targetFolder = await db
          .prepare('SELECT id FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
          .bind(targetFolderId, user.id, spaceId)
          .first<{ id: number }>();
        if (!targetFolder) return errorJson(404, 'Target folder not found in space', 'NOT_FOUND');
        const uniqueIds = [...new Set(ids)];
        const placeholders = uniqueIds.map(() => '?').join(', ');
        const owned = await db
          .prepare(`SELECT id FROM links WHERE user_id = ? AND space_id = ? AND id IN (${placeholders})`)
          .bind(user.id, spaceId, ...uniqueIds)
          .all<{ id: number }>();
        // Reject mixed-space batches atomically with zero partial mutation.
        if ((owned.results?.length ?? 0) !== uniqueIds.length) {
          return errorJson(404, 'One or more bookmarks do not belong to this space', 'NOT_FOUND');
        }
        await db
          .prepare(`UPDATE links SET folder_id = ?, updated_at = ? WHERE user_id = ? AND space_id = ? AND id IN (${placeholders})`)
          .bind(targetFolderId, new Date().toISOString(), user.id, spaceId, ...uniqueIds)
          .run();
        return json({ moved: uniqueIds.length });
      }

      const searchMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)\/search$/);
      if (method === 'GET' && searchMatch) {
        const spaceId = Number(searchMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId);
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');
        const q = url.searchParams.get('q') ?? '';
        const found = await searchBookmarksInSpace(db, user.id, spaceId, q, Number(url.searchParams.get('limit') ?? 50));
        return json({ spaceId, query: q, bookmarks: found.items, d1Meta: found.d1Meta });
      }

      const exportMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)\/export$/);
      if (method === 'GET' && exportMatch) {
        const spaceId = Number(exportMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId, { allowArchived: true });
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');
        const [folders, links] = await Promise.all([
          db.prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC').bind(user.id, spaceId).all<FolderDbRow>(),
          db.prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC').bind(user.id, spaceId).all<LinkDbRow>(),
        ]);
        return json({
          kind: 'nono.worker-space-export',
          version: 1,
          exportedAt: new Date().toISOString(),
          space: formatSpace(space),
          folders: (folders.results ?? []).map(formatFolder),
          bookmarks: (links.results ?? []).map(formatLink),
        });
      }

      const tokensMatch = pathname.match(/^\/api\/dashboard\/spaces\/(\d+)\/tokens$/);
      if (tokensMatch) {
        const spaceId = Number(tokensMatch[1]);
        const space = await requireActiveSpace(db, user.id, spaceId);
        if (!space) return errorJson(404, 'Space not found', 'NOT_FOUND');

        if (method === 'GET') {
          const rows = await db
            .prepare('SELECT id, user_id, space_id, token_prefix, name, scopes_json, revoked_at, expires_at, created_at FROM space_tokens WHERE user_id = ? AND space_id = ? ORDER BY id DESC')
            .bind(user.id, spaceId)
            .all<SpaceTokenDbRow>();
          return json({
            tokens: (rows.results ?? []).map((t) => ({
              id: t.id,
              spaceId: t.space_id,
              prefix: t.token_prefix,
              name: t.name,
              scopes: parseJson<string[]>(t.scopes_json, []),
              revokedAt: t.revoked_at,
              expiresAt: t.expires_at,
              createdAt: t.created_at,
            })),
          });
        }
        if (method === 'POST') {
          const body = await readBody(request);
          const name = String(body.name ?? 'Space Token').trim();
          const requestedScopes = Array.isArray(body.scopes)
            ? body.scopes.map(String).filter((s) => ALLOWED_TOKEN_SCOPES.has(s))
            : ['bookmarks:read'];
          if (!requestedScopes.length) return errorJson(400, 'At least one valid scope required', 'INVALID_SCOPES');
          const rawToken = `nono_sp_${randomToken(24)}`;
          const tokenHash = await sha256Hex(rawToken);
          const now = new Date().toISOString();
          const res = await db
            .prepare(
              `INSERT INTO space_tokens (user_id, space_id, token_hash, token_prefix, name, scopes_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(user.id, spaceId, tokenHash, rawToken.slice(0, 14), name, JSON.stringify([...new Set(requestedScopes)]), now)
            .run();
          return json(
            {
              id: Number(res.meta.last_row_id),
              spaceId,
              name,
              scopes: [...new Set(requestedScopes)],
              token: rawToken,
            },
            201,
          );
        }
      }

      const revokeMatch = pathname.match(/^\/api\/dashboard\/tokens\/(\d+)$/);
      if (method === 'DELETE' && revokeMatch) {
        const tokenId = Number(revokeMatch[1]);
        const res = await db
          .prepare('UPDATE space_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
          .bind(new Date().toISOString(), tokenId, user.id)
          .run();
        if (!res.meta.changes) return errorJson(404, 'Token not found', 'NOT_FOUND');
        return json({ revoked: true, id: tokenId });
      }

      return errorJson(404, 'Dashboard route not found', 'NOT_FOUND');
    }

    // 6. Public Navigation (`/api/nav`, `/api/nav/:username`, `/api/nav/:username/:spaceSlug`)
    if (method === 'GET' && pathname === '/api/nav') {
      const auth = await authenticateRequest(request, db);
      const home = await db
        .prepare(
          `SELECT s.*, u.username AS owner_username
             FROM spaces s
             JOIN users u ON u.id = s.user_id
            WHERE s.is_home = 1 AND s.archived_at IS NULL AND u.is_owner = 1 AND u.status = 'active'`,
        )
        .first<SpaceDbRow & { owner_username: string }>();
      if (!home) return errorJson(404, 'Homepage not configured', 'NOT_FOUND');
      return handlePublicNavigation(db, auth?.user ?? null, home, home.owner_username);
    }

    const navSpaceMatch = pathname.match(/^\/api\/nav\/([^/]+)(?:\/([^/]+))?$/);
    if (method === 'GET' && navSpaceMatch) {
      const auth = await authenticateRequest(request, db);
      const address = decodeURIComponent(navSpaceMatch[1]);
      const spaceSlug = navSpaceMatch[2] ? decodeURIComponent(navSpaceMatch[2]) : null;

      if (!spaceSlug) {
        // Check legacySlug first (e.g. `/Nono`), then username's default space.
        const legacy = await db
          .prepare(
            `SELECT s.*, u.username AS owner_username
               FROM spaces s
               JOIN users u ON u.id = s.user_id
              WHERE s.legacy_slug = ? AND s.archived_at IS NULL AND u.status = 'active'`,
          )
          .bind(address)
          .first<SpaceDbRow & { owner_username: string }>();
        if (legacy) return handlePublicNavigation(db, auth?.user ?? null, legacy, legacy.owner_username);

        const defaultSpace = await db
          .prepare(
            `SELECT s.*, u.username AS owner_username
               FROM spaces s
               JOIN users u ON u.id = s.user_id
              WHERE u.username = ? COLLATE NOCASE AND s.is_default = 1 AND s.archived_at IS NULL AND u.status = 'active'`,
          )
          .bind(address)
          .first<SpaceDbRow & { owner_username: string }>();
        return handlePublicNavigation(db, auth?.user ?? null, defaultSpace, defaultSpace?.owner_username ?? address);
      }

      const fixedSpace = await db
        .prepare(
          `SELECT s.*, u.username AS owner_username
             FROM spaces s
             JOIN users u ON u.id = s.user_id
            WHERE u.username = ? COLLATE NOCASE AND s.slug = ? AND s.archived_at IS NULL AND u.status = 'active'`,
        )
        .bind(address, spaceSlug)
        .first<SpaceDbRow & { owner_username: string }>();
      return handlePublicNavigation(db, auth?.user ?? null, fixedSpace, fixedSpace?.owner_username ?? address);
    }

    return errorJson(404, 'Not found', 'NOT_FOUND');
  },
};
