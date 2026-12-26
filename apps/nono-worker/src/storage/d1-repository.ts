import { randomUUID } from 'node:crypto';
import {
  auditDetailsVisible,
  decodeTrashCursor,
  defaultSite,
  hasLinkIssue,
  importLinkFields,
  linkSearchTerms,
  resolveImportFolderId,
  trashPage,
  type ApiTokenRecord,
  type AppConfigRecord,
  type AuditConfigRecord,
  type AuditLogQuery,
  type AuditLogRecord,
  type AuthSessionRecord,
  type BackupAutomationRecord,
  type BookmarkImportPlan,
  type BookmarkSaveInput,
  type CreatedApiTokenRecord,
  type CreatedAuthSessionRecord,
  type FolderRecord,
  type FolderShareRecord,
  type LinkHealthUpdate,
  type LinkRecord,
  type LinkSearchHit,
  type LinkSearchOptions,
  type MobileBookmarkOutcome,
  type MobileBookmarkRequestRecord,
  type MobileBookmarkSaveInput,
  type MobileBookmarkSaveResult,
  type PasskeyCredentialRecord,
  type Repository,
  type SiteRecord,
  type TagSummary,
  type TrashItemRecord,
  type TrashItemSummary,
  type TrashListOptions,
  type UserRecord,
  type WebAuthnChallengeRecord,
} from '../../../../packages/server/src/services/repository.js';
import {
  assertAdminSurvives,
  assertUserManagement,
  computeAccess,
  defaultAccessPolicy,
  hardLimits,
  type AccessPolicy,
  type AttributeValue,
  type GroupMembership,
  type Membership,
  type PlatformPermission,
  type Quotas,
  type Rules,
} from '../../../../packages/server/src/services/access-policy.service.js';
import {
  assertLoginMethod,
  assertOwnerLogin,
  effectiveLoginMethods,
  ownerLoginAvailability,
  registrationIsOpen,
  type LoginMethod,
} from '../../../../packages/server/src/services/login-policy.service.js';
import {
  assertProof,
  cooldown,
  invalidCode,
  invalidInvite,
  readPolicy,
  type RegistrationPolicy,
  type RegistrationProof,
} from '../../../../packages/server/src/services/registration-policy.js';
import {
  assertOwnedIds,
  assertQuota,
  assertSpacePatch,
  spaceChanges,
  spaceContext,
  spaceNotFound,
  type SpaceContext,
  type SpacePatch,
  type SpaceRecord,
  type SpaceScope,
  type SpaceVisibility,
} from '../../../../packages/server/src/services/space.service.js';
import { generateApiToken, generateSessionToken, hashApiToken, hashSessionToken } from '../../../../packages/server/src/utils/crypto.js';
import { isReservedSlug } from '../../../../packages/server/src/utils/site-settings.js';
import { buildFtsMatchQuery, buildSearchText, escapeSqlLike, tokenizeForCjkFts } from '../search.js';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function httpError(statusCode: number, message: string, code?: string) {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

interface UserRow {
  id: number;
  username: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: 'admin' | 'user';
  is_owner: number;
  status: 'active' | 'disabled';
  membership: Membership;
  vip_expires_at: string | null;
  email_verified_at: string | null;
  platform_permissions_json: string;
  group_memberships_json: string;
  attributes_json: string;
  business_rules_json: string;
  quota_overrides_json: string;
  llm_provider: string | null;
  llm_api_key: string | null;
  llm_model: string | null;
  llm_base_url: string | null;
  llm_reasoning_effort: string | null;
  space_ordinal_high_watermark: number;
  created_at: string;
  updated_at: string;
}

interface SiteRow {
  id: number;
  user_id: number;
  name: string;
  description: string;
  slug: string;
  background_image: string | null;
  background_color: string;
  font_color: string;
  search_url_template: string;
  local_search_first: number;
  guest_access_enabled: number;
  guest_access_password_hash: string | null;
  settings_json: string;
  created_at: string;
  updated_at: string;
}

interface SpaceRow {
  id: number;
  user_id: number;
  ordinal: number;
  slug: string;
  legacy_slug: string | null;
  name: string;
  visibility: SpaceVisibility;
  listed: number;
  is_default: number;
  is_home: number;
  appearance_json: string;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface FolderRow {
  id: number;
  user_id: number;
  space_id: number;
  parent_id: number | null;
  name: string;
  icon: string | null;
  description: string | null;
  sort_order: number;
  password_hash: string | null;
  password_hint: string | null;
  visibility: 'inherited' | 'private' | 'public';
  is_inbox: number;
  created_at: string;
  updated_at: string;
}

interface LinkRow {
  id: number;
  user_id: number;
  space_id: number;
  folder_id: number;
  name: string;
  url: string;
  url_normalized: string;
  icon: string | null;
  description: string | null;
  sort_order: number;
  health_check_enabled: number;
  health_status: LinkRecord['healthStatus'];
  health_status_code: number | null;
  health_reason: string | null;
  health_final_url: string | null;
  health_checked_at: string | null;
  click_count: number;
  last_clicked_at: string | null;
  tags_json: string;
  search_text: string;
  created_at: string;
  updated_at: string;
}

interface FolderShareRow {
  id: number;
  user_id: number;
  space_id: number;
  folder_id: number;
  token_hash: string;
  token_encrypted: string;
  expires_at: string | null;
  view_count: number;
  last_viewed_at: string | null;
  created_at: string;
}

interface TrashRow {
  id: string;
  user_id: number;
  space_id: number;
  kind: TrashItemRecord['kind'];
  entity_id: number;
  label: string;
  payload_json?: string;
  deleted_at: string;
}

interface ApiTokenRow {
  id: number;
  user_id: number;
  space_id: number;
  all_spaces: number;
  token_hash: string;
  token_prefix: string;
  name: string;
  scopes_json: string;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

interface AuthSessionRow {
  id: string;
  user_id: number;
  token_hash: string;
  user_agent: string | null;
  ip_address: string | null;
  last_seen_at: string;
  expires_at: string;
  created_at: string;
}

interface PasskeyRow {
  id: string;
  user_id: number;
  name: string;
  public_key_b64: string;
  counter: number;
  transports_json: string;
  device_type: string;
  backed_up: number;
  last_used_at: string | null;
  created_at: string;
}

interface ChallengeRow {
  id: string;
  user_id: number | null;
  challenge: string;
  type: 'registration' | 'authentication';
  expires_at: string;
  created_at: string;
}

interface AuditLogRow {
  id: number;
  actor_user_id: number | null;
  actor_username: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  resource_label: string | null;
  result: AuditLogRecord['result'];
  status_code: number;
  ip_address: string | null;
  user_agent: string | null;
  details_json: string;
  created_at: string;
}

interface MobileBookmarkRequestRow {
  id: number;
  user_id: number;
  space_id: number;
  request_id: string;
  content_hash: string;
  link_id: number | null;
  outcome: MobileBookmarkOutcome;
  created_at: string;
}

interface InviteRow {
  id: number;
  digest: string;
  email: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

function mapUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role,
    isOwner: Boolean(row.is_owner),
    status: row.status,
    membership: row.membership,
    vipExpiresAt: toDate(row.vip_expires_at),
    emailVerifiedAt: toDate(row.email_verified_at),
    platformPermissions: parseJson<PlatformPermission[]>(row.platform_permissions_json, []),
    groupMemberships: parseJson<GroupMembership[]>(row.group_memberships_json, []),
    attributes: parseJson<Record<string, AttributeValue>>(row.attributes_json, {}),
    businessRules: parseJson<Rules>(row.business_rules_json, {}),
    quotaOverrides: parseJson<Quotas>(row.quota_overrides_json, {}),
    llmProvider: row.llm_provider,
    llmApiKey: row.llm_api_key,
    llmModel: row.llm_model,
    llmBaseUrl: row.llm_base_url,
    llmReasoningEffort: row.llm_reasoning_effort,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapSite(row: SiteRow): SiteRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description,
    slug: row.slug,
    backgroundImage: row.background_image,
    backgroundColor: row.background_color,
    fontColor: row.font_color,
    searchUrlTemplate: row.search_url_template,
    localSearchFirst: Boolean(row.local_search_first),
    guestAccessEnabled: Boolean(row.guest_access_enabled),
    guestAccessPasswordHash: row.guest_access_password_hash,
    settings: parseJson<Record<string, unknown>>(row.settings_json, {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapSpace(row: SpaceRow): SpaceRecord {
  return {
    id: row.id,
    userId: row.user_id,
    ordinal: row.ordinal,
    slug: row.slug,
    legacySlug: row.legacy_slug,
    name: row.name,
    visibility: row.visibility,
    listed: Boolean(row.listed),
    isDefault: Boolean(row.is_default),
    isHome: Boolean(row.is_home),
    appearance: parseJson<SpaceRecord['appearance']>(row.appearance_json, {}),
    archivedAt: toDate(row.archived_at),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapFolder(row: FolderRow): FolderRecord {
  return {
    id: row.id,
    userId: row.user_id,
    spaceId: row.space_id,
    parentId: row.parent_id,
    name: row.name,
    icon: row.icon,
    description: row.description,
    sortOrder: row.sort_order,
    passwordHash: row.password_hash,
    passwordHint: row.password_hint,
    visibility: row.visibility,
    isInbox: Boolean(row.is_inbox),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapLink(row: LinkRow): LinkRecord {
  return {
    id: row.id,
    folderId: row.folder_id,
    name: row.name,
    url: row.url,
    icon: row.icon,
    description: row.description,
    sortOrder: row.sort_order,
    healthCheckEnabled: Boolean(row.health_check_enabled),
    healthStatus: row.health_status,
    healthStatusCode: row.health_status_code,
    healthReason: row.health_reason,
    healthFinalUrl: row.health_final_url,
    healthCheckedAt: toDate(row.health_checked_at),
    clickCount: row.click_count,
    lastClickedAt: toDate(row.last_clicked_at),
    tags: parseJson<string[]>(row.tags_json, []),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapShare(row: FolderShareRow): FolderShareRecord {
  return {
    id: row.id,
    userId: row.user_id,
    spaceId: row.space_id,
    folderId: row.folder_id,
    tokenHash: row.token_hash,
    tokenEncrypted: row.token_encrypted,
    expiresAt: toDate(row.expires_at),
    viewCount: row.view_count,
    lastViewedAt: toDate(row.last_viewed_at),
    createdAt: new Date(row.created_at),
  };
}

function mapToken(row: ApiTokenRow): ApiTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    spaceId: row.space_id,
    allSpaces: Boolean(row.all_spaces),
    tokenHash: row.token_hash,
    tokenPrefix: row.token_prefix,
    name: row.name,
    scopes: parseJson<string[]>(row.scopes_json, []),
    expiresAt: toDate(row.expires_at),
    lastUsedAt: toDate(row.last_used_at),
    createdAt: new Date(row.created_at),
  };
}

function mapSession(row: AuthSessionRow): AuthSessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    userAgent: row.user_agent,
    ipAddress: row.ip_address,
    lastSeenAt: new Date(row.last_seen_at),
    expiresAt: new Date(row.expires_at),
    createdAt: new Date(row.created_at),
  };
}

function mapPasskey(row: PasskeyRow): PasskeyCredentialRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    publicKey: Uint8Array.from(Buffer.from(row.public_key_b64, 'base64')),
    counter: BigInt(row.counter),
    transports: parseJson<string[]>(row.transports_json, []),
    deviceType: row.device_type,
    backedUp: Boolean(row.backed_up),
    lastUsedAt: toDate(row.last_used_at),
    createdAt: new Date(row.created_at),
  };
}

function mapAudit(row: AuditLogRow): AuditLogRecord {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    actorUsername: row.actor_username,
    actorRole: row.actor_role,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    resourceLabel: row.resource_label,
    result: row.result,
    statusCode: row.status_code,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    details: parseJson<Record<string, unknown>>(row.details_json, {}),
    createdAt: new Date(row.created_at),
  };
}

function mapInvite(row: InviteRow) {
  return {
    id: row.id,
    digest: row.digest,
    email: row.email,
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
    usedAt: toDate(row.used_at),
    revokedAt: toDate(row.revoked_at),
  };
}

function collectFolderIds(folders: FolderRecord[], rootId: number): number[] {
  const ids = new Set<number>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        changed = true;
      }
    }
  }
  return [...ids];
}

function topLevelFolderIds(folders: FolderRecord[], requestedIds: number[]): number[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const selected = new Set(requestedIds.filter((id) => byId.has(id)));
  return [...selected].filter((id) => {
    let parentId = byId.get(id)?.parentId ?? null;
    while (parentId) {
      if (selected.has(parentId)) return false;
      parentId = byId.get(parentId)?.parentId ?? null;
    }
    return true;
  });
}

function reviveFolderRecords(value: unknown): FolderRecord[] {
  if (!Array.isArray(value)) throw httpError(409, 'Invalid trash snapshot');
  return value.map((item) => {
    const record = item as FolderRecord;
    return { ...record, createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt) };
  });
}

function reviveLinkRecord(value: unknown): LinkRecord {
  if (!value || typeof value !== 'object') throw httpError(409, 'Invalid trash snapshot');
  const record = value as LinkRecord;
  return {
    ...record,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    healthCheckedAt: record.healthCheckedAt ? new Date(record.healthCheckedAt) : null,
    lastClickedAt: record.lastClickedAt ? new Date(record.lastClickedAt) : null,
  };
}

function reviveLinkRecords(value: unknown): LinkRecord[] {
  if (!Array.isArray(value)) throw httpError(409, 'Invalid trash snapshot');
  return value.map(reviveLinkRecord);
}

function assertExactIds(actual: number[], expected: number[]) {
  if (actual.length !== expected.length || new Set(actual).size !== actual.length) {
    throw httpError(409, 'Bookmark order changed; reload and try again');
  }
  const expectedSet = new Set(expected);
  if (actual.some((id) => !expectedSet.has(id))) {
    throw httpError(409, 'Bookmark order changed; reload and try again');
  }
}

export function createD1Repository(getDb: () => D1Database): Repository {
  const db = () => getDb();

  async function ensureConfigRow() {
    let row = await db()
      .prepare('SELECT * FROM app_config WHERE id = 1')
      .first<Record<string, unknown>>();
    if (!row) {
      const policy = defaultAccessPolicy();
      await db()
        .prepare(
          `INSERT OR IGNORE INTO app_config (id, allow_registration, default_role, settings_json, initialized_at, access_policy_json, login_methods_json, registration_policy_json)
           VALUES (1, 0, 'user', '{}', NULL, ?, '["password","passkey"]', '{}')`,
        )
        .bind(JSON.stringify(policy))
        .run();
      row = (await db().prepare('SELECT * FROM app_config WHERE id = 1').first<Record<string, unknown>>())!;
    }
    return row;
  }

  async function upsertFts(linkId: number, userId: number, spaceId: number, searchText: string) {
    const tokens = tokenizeForCjkFts(searchText);
    await db().batch([
      db().prepare('DELETE FROM links_fts WHERE link_id = ?').bind(linkId),
      db().prepare('INSERT INTO links_fts (link_id, user_id, space_id, tokens) VALUES (?, ?, ?, ?)').bind(linkId, userId, spaceId, tokens),
    ]);
  }

  async function deleteFts(linkIds: number[]) {
    if (!linkIds.length) return;
    const placeholders = linkIds.map(() => '?').join(', ');
    await db().prepare(`DELETE FROM links_fts WHERE link_id IN (${placeholders})`).bind(...linkIds).run();
  }

  async function findActiveSpace(scope: SpaceScope, original = false): Promise<SpaceRecord | null> {
    if (typeof scope === 'number') {
      const col = original ? 's.ordinal = 1' : 's.is_default = 1';
      const row = await db()
        .prepare(
          `SELECT s.* FROM spaces s JOIN users u ON u.id = s.user_id
            WHERE s.user_id = ? AND ${col} AND s.archived_at IS NULL AND u.status != 'disabled'
            LIMIT 1`,
        )
        .bind(scope)
        .first<SpaceRow>();
      return row ? mapSpace(row) : null;
    }
    const row = await db()
      .prepare(
        `SELECT s.* FROM spaces s JOIN users u ON u.id = s.user_id
          WHERE s.user_id = ? AND s.id = ? AND s.archived_at IS NULL AND u.status != 'disabled'
          LIMIT 1`,
      )
      .bind(scope.userId, scope.spaceId)
      .first<SpaceRow>();
    return row ? mapSpace(row) : null;
  }

  async function activeSpace(scope: SpaceScope): Promise<SpaceRecord> {
    const space = await findActiveSpace(scope, true);
    if (!space) throw spaceNotFound();
    return space;
  }

  async function getAccessPolicyInternal(): Promise<AccessPolicy> {
    const row = await ensureConfigRow();
    return parseJson<AccessPolicy>(row.access_policy_json as string | null, defaultAccessPolicy());
  }

  async function checkSpaceQuota(space: SpaceRecord, key: 'folders' | 'bookmarks' | 'batch', added: number) {
    if (!added) return;
    const userRow = await db().prepare('SELECT * FROM users WHERE id = ? AND status != ?').bind(space.userId, 'disabled').first<UserRow>();
    if (!userRow) throw spaceNotFound();
    const user = mapUser(userRow);
    const policy = await getAccessPolicyInternal();
    let used = 0;
    if (key === 'folders') {
      const r = await db().prepare('SELECT COUNT(*) AS c FROM folders WHERE user_id = ? AND space_id = ?').bind(space.userId, space.id).first<{ c: number }>();
      used = Number(r?.c ?? 0);
    } else if (key === 'bookmarks') {
      const r = await db().prepare('SELECT COUNT(*) AS c FROM links WHERE user_id = ? AND space_id = ?').bind(space.userId, space.id).first<{ c: number }>();
      used = Number(r?.c ?? 0);
    }
    assertQuota(user, policy, key, used, added);
  }

  async function getOwnerSpaceBySlugInternal(slug: string, includeArchived = false): Promise<SpaceRecord | null> {
    const archivedClause = includeArchived ? '' : 'AND s.archived_at IS NULL';
    const row = await db()
      .prepare(
        `SELECT s.* FROM spaces s JOIN users u ON u.id = s.user_id
          WHERE u.is_owner = 1 AND s.slug = ? COLLATE NOCASE ${archivedClause}
          LIMIT 1`,
      )
      .bind(slug)
      .first<SpaceRow>();
    return row ? mapSpace(row) : null;
  }

  async function isAddressTaken(slug: string, excludeUserId?: number): Promise<boolean> {
    const lower = slug.toLowerCase();
    const userClause = excludeUserId !== undefined ? 'AND id != ?' : '';
    const siteClause = excludeUserId !== undefined ? 'AND user_id != ?' : '';
    const bindsUser = excludeUserId !== undefined ? [lower, excludeUserId] : [lower];
    const bindsSite = excludeUserId !== undefined ? [lower, excludeUserId] : [lower];
    const [u, s, sp, ownerSp] = await Promise.all([
      db().prepare(`SELECT 1 AS ok FROM users WHERE username = ? COLLATE NOCASE ${userClause} LIMIT 1`).bind(...bindsUser).first(),
      db().prepare(`SELECT 1 AS ok FROM sites WHERE slug = ? COLLATE NOCASE ${siteClause} LIMIT 1`).bind(...bindsSite).first(),
      db().prepare(`SELECT 1 AS ok FROM spaces WHERE legacy_slug = ? COLLATE NOCASE ${siteClause} LIMIT 1`).bind(...bindsSite).first(),
      getOwnerSpaceBySlugInternal(lower, true),
    ]);
    return Boolean(u || s || sp || (ownerSp && ownerSp.userId !== excludeUserId));
  }

  async function consumeRegistrationProof(email: string, proof: RegistrationProof) {
    const now = new Date().toISOString();
    if (proof.inviteDigest) {
      const res = await db()
        .prepare(
          `UPDATE registration_invites
              SET used_at = ?
            WHERE digest = ? AND (email IS NULL OR email = ?)
              AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
        )
        .bind(now, proof.inviteDigest, email, now)
        .run();
      if (Number(res.meta.changes ?? 0) !== 1) invalidInvite();
    }
    if (proof.digest && proof.addressHash) {
      const res = await db()
        .prepare('DELETE FROM registration_codes WHERE address_hash = ? AND digest = ? AND expires_at > ?')
        .bind(proof.addressHash, proof.digest, now)
        .run();
      if (Number(res.meta.changes ?? 0) !== 1) invalidCode();
    }
  }

  async function insertLinkAtomic(
    space: SpaceRecord,
    user: UserRecord,
    policy: AccessPolicy,
    folderId: number,
    linkInput: Omit<LinkRecord, 'id' | 'folderId' | 'createdAt' | 'updatedAt'>,
  ): Promise<LinkRecord> {
    const limit = computeAccess(user, policy).quotas.bookmarks.limit;
    const now = new Date().toISOString();
    const tags = linkInput.tags ?? [];
    const searchText = buildSearchText({
      name: linkInput.name,
      url: linkInput.url,
      description: linkInput.description ?? null,
      tags,
    });
    const res = await db()
      .prepare(
        `INSERT INTO links (
           user_id, space_id, folder_id, name, url, url_normalized, icon, description, sort_order,
           health_check_enabled, health_status, health_status_code, health_reason, health_final_url, health_checked_at,
           click_count, last_clicked_at, tags_json, search_text, created_at, updated_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM links WHERE user_id = ? AND space_id = ?) < ?`,
      )
      .bind(
        space.userId,
        space.id,
        folderId,
        linkInput.name,
        linkInput.url,
        linkInput.url.toLowerCase(),
        linkInput.icon ?? null,
        linkInput.description ?? null,
        linkInput.sortOrder ?? 0,
        linkInput.healthCheckEnabled === false ? 0 : 1,
        linkInput.healthStatus ?? null,
        linkInput.healthStatusCode ?? null,
        linkInput.healthReason ?? null,
        linkInput.healthFinalUrl ?? null,
        toIso(linkInput.healthCheckedAt),
        linkInput.clickCount ?? 0,
        toIso(linkInput.lastClickedAt),
        JSON.stringify(tags),
        searchText,
        now,
        now,
        space.userId,
        space.id,
        limit,
      )
      .run();
    if (!res.meta.changes) {
      throw httpError(409, `Quota exceeded: bookmarks (${limit})`, 'QUOTA_EXCEEDED');
    }
    const linkId = Number(res.meta.last_row_id);
    await upsertFts(linkId, space.userId, space.id, searchText);
    const created = await db().prepare('SELECT * FROM links WHERE id = ?').bind(linkId).first<LinkRow>();
    return mapLink(created!);
  }

  async function saveInSpace(space: SpaceRecord, input: BookmarkSaveInput): Promise<{ link: LinkRecord; existing: boolean }> {
    const userRow = await db().prepare('SELECT * FROM users WHERE id = ? AND status != ?').bind(space.userId, 'disabled').first<UserRow>();
    if (!userRow) throw spaceNotFound();
    const user = mapUser(userRow);
    const policy = await getAccessPolicyInternal();

    let folderId: number | undefined;
    if (input.folderId !== undefined) {
      const f = await db()
        .prepare('SELECT id FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(input.folderId, space.userId, space.id)
        .first<{ id: number }>();
      if (!f) throw httpError(404, 'Folder not found');
      folderId = f.id;
    }

    if (!input.allowDuplicate) {
      const existing = await db()
        .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? AND url = ? ORDER BY id ASC LIMIT 1')
        .bind(space.userId, space.id, input.link.url)
        .first<LinkRow>();
      if (existing) return { link: mapLink(existing), existing: true };
    }

    if (folderId === undefined) {
      if (input.folderName) {
        const named = await db()
          .prepare('SELECT id FROM folders WHERE user_id = ? AND space_id = ? AND parent_id IS NULL AND name = ? AND is_inbox = 0 LIMIT 1')
          .bind(space.userId, space.id, input.folderName)
          .first<{ id: number }>();
        if (named) {
          folderId = named.id;
        } else {
          const created = await repo.createFolder({
            userId: space.userId,
            spaceId: space.id,
            parentId: null,
            name: input.folderName,
            icon: '',
            description: '',
            sortOrder: 0,
            visibility: 'private',
            isInbox: false,
          });
          folderId = created.id;
        }
      } else {
        let inbox = await db()
          .prepare('SELECT id FROM folders WHERE user_id = ? AND space_id = ? AND is_inbox = 1 LIMIT 1')
          .bind(space.userId, space.id)
          .first<{ id: number }>();
        if (!inbox) {
          const folderLimit = computeAccess(user, policy).quotas.folders.limit;
          const now = new Date().toISOString();
          const res = await db()
            .prepare(
              `INSERT OR IGNORE INTO folders (user_id, space_id, parent_id, name, icon, description, sort_order, visibility, is_inbox, created_at, updated_at)
               SELECT ?, ?, NULL, '收件箱', '', '', 0, 'private', 1, ?, ?
               WHERE (SELECT COUNT(*) FROM folders WHERE user_id = ? AND space_id = ?) < ?`,
            )
            .bind(space.userId, space.id, now, now, space.userId, space.id, folderLimit)
            .run();
          inbox = await db()
            .prepare('SELECT id FROM folders WHERE user_id = ? AND space_id = ? AND is_inbox = 1 LIMIT 1')
            .bind(space.userId, space.id)
            .first<{ id: number }>();
          if (!inbox) {
            if (!res.meta.changes) throw httpError(409, `Quota exceeded: folders (${folderLimit})`, 'QUOTA_EXCEEDED');
            throw httpError(500, 'Failed to create inbox folder');
          }
        }
        folderId = inbox.id;
      }
    }

    const link = await insertLinkAtomic(space, user, policy, folderId, input.link);
    return { link, existing: false };
  }

  const registration: Repository['registration'] = {
    async list() {
      const rows = await db().prepare('SELECT * FROM registration_invites ORDER BY id DESC LIMIT 100').all<InviteRow>();
      return (rows.results ?? []).map(mapInvite);
    },
    async issue(input) {
      const now = new Date().toISOString();
      const res = await db()
        .prepare('INSERT INTO registration_invites (digest, email, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .bind(input.digest, input.email ?? null, now, input.expiresAt.toISOString())
        .run();
      const row = await db().prepare('SELECT * FROM registration_invites WHERE id = ?').bind(Number(res.meta.last_row_id)).first<InviteRow>();
      return mapInvite(row!);
    },
    async revoke(id: number) {
      await db()
        .prepare('UPDATE registration_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL')
        .bind(new Date().toISOString(), id)
        .run();
    },
    async checkInvite(digest: string, email: string) {
      const now = new Date().toISOString();
      const row = await db()
        .prepare(
          `SELECT id FROM registration_invites
            WHERE digest = ? AND (email IS NULL OR email = ?)
              AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
            LIMIT 1`,
        )
        .bind(digest, email, now)
        .first();
      if (!row) invalidInvite();
    },
    async reserve(code) {
      const nowIso = new Date().toISOString();
      const cutoffIso = new Date(code.sentAt.getTime() - 60_000).toISOString();
      await db().prepare('DELETE FROM registration_codes WHERE expires_at <= ?').bind(nowIso).run();
      const existing = await db()
        .prepare('SELECT sent_at FROM registration_codes WHERE address_hash = ?')
        .bind(code.addressHash)
        .first<{ sent_at: string }>();
      if (existing && existing.sent_at > cutoffIso) cooldown();
      await db()
        .prepare(
          `INSERT INTO registration_codes (address_hash, digest, sent_at, expires_at, attempts)
           VALUES (?, ?, ?, ?, 0)
           ON CONFLICT(address_hash) DO UPDATE SET digest = excluded.digest, sent_at = excluded.sent_at, expires_at = excluded.expires_at, attempts = 0`,
        )
        .bind(code.addressHash, code.digest, code.sentAt.toISOString(), code.expiresAt.toISOString())
        .run();
    },
    async cancel(proof) {
      await db()
        .prepare('DELETE FROM registration_codes WHERE address_hash = ? AND digest = ?')
        .bind(proof.addressHash, proof.digest)
        .run();
    },
    async attempt(proof) {
      const nowIso = new Date().toISOString();
      const row = await db()
        .prepare('SELECT digest, attempts, expires_at FROM registration_codes WHERE address_hash = ?')
        .bind(proof.addressHash)
        .first<{ digest: string; attempts: number; expires_at: string }>();
      if (!row || row.expires_at <= nowIso || row.attempts >= 5) invalidCode();
      await db()
        .prepare('UPDATE registration_codes SET attempts = attempts + 1 WHERE address_hash = ? AND attempts < 5')
        .bind(proof.addressHash)
        .run();
      if (row.digest !== proof.digest) invalidCode();
    },
  };

  const repo: Repository = {
    registration,

    async getConfig(): Promise<AppConfigRecord> {
      const row = await ensureConfigRow();
      return {
        id: 1,
        allowRegistration: Boolean(row.allow_registration),
        defaultRole: (row.default_role as 'admin' | 'user') || 'user',
        settings: parseJson<Record<string, unknown>>(row.settings_json as string | null, {}),
        initializedAt: toDate(row.initialized_at as string | null),
        loginMethods: parseJson<LoginMethod[]>(row.login_methods_json as string | null, ['password', 'passkey']),
        registrationPolicy: parseJson<RegistrationPolicy | undefined>(row.registration_policy_json as string | null, undefined),
      };
    },

    async getAccessPolicy() {
      return getAccessPolicyInternal();
    },

    async updateAccessPolicy(update) {
      const current = await getAccessPolicyInternal();
      const next = update(structuredClone(current));
      await db()
        .prepare('UPDATE app_config SET access_policy_json = ? WHERE id = 1')
        .bind(JSON.stringify(next))
        .run();
      return structuredClone(next);
    },

    async updateConfig(input) {
      const current = await repo.getConfig();
      const next: AppConfigRecord = {
        ...current,
        ...input,
        id: 1,
      };
      await db()
        .prepare(
          `UPDATE app_config
              SET allow_registration = ?, default_role = ?, settings_json = ?, initialized_at = ?, registration_policy_json = ?
            WHERE id = 1`,
        )
        .bind(
          next.allowRegistration ? 1 : 0,
          next.defaultRole,
          JSON.stringify(next.settings ?? {}),
          toIso(next.initializedAt),
          JSON.stringify(next.registrationPolicy ?? {}),
        )
        .run();
      return next;
    },

    async updateLoginMethods(ownerId, methods) {
      const ownerRow = await db().prepare('SELECT * FROM users WHERE id = ? AND is_owner = 1 AND status != ?').bind(ownerId, 'disabled').first<UserRow>();
      if (!ownerRow) throw httpError(403, 'Site owner required');
      const owner = mapUser(ownerRow);
      const passkeyCountRow = await db()
        .prepare('SELECT COUNT(*) AS c FROM passkey_credentials WHERE user_id = ? AND last_used_at IS NOT NULL')
        .bind(ownerId)
        .first<{ c: number }>();
      assertOwnerLogin(methods, ownerLoginAvailability(owner, Number(passkeyCountRow?.c ?? 0)));
      await db().prepare('UPDATE app_config SET login_methods_json = ? WHERE id = 1').bind(JSON.stringify(methods)).run();
    },

    async getBackupAutomation(): Promise<BackupAutomationRecord> {
      let row = await db().prepare('SELECT * FROM backup_automation WHERE id = 1').first<Record<string, unknown>>();
      if (!row) {
        const now = new Date().toISOString();
        await db()
          .prepare(
            `INSERT OR IGNORE INTO backup_automation (id, enabled, cadence, hour, weekday, retention_days, max_backups, created_at, updated_at)
             VALUES (1, 0, 'daily', 3, 0, 30, 7, ?, ?)`,
          )
          .bind(now, now)
          .run();
        row = (await db().prepare('SELECT * FROM backup_automation WHERE id = 1').first<Record<string, unknown>>())!;
      }
      return {
        id: 1,
        enabled: Boolean(row.enabled),
        cadence: (row.cadence as 'daily' | 'weekly') || 'daily',
        hour: Number(row.hour ?? 3),
        weekday: Number(row.weekday ?? 0),
        retentionDays: Number(row.retention_days ?? 30),
        maxBackups: Number(row.max_backups ?? 7),
        lastScheduledFor: (row.last_scheduled_for as string | null) ?? null,
        lastStartedAt: toDate(row.last_started_at as string | null),
        lastCompletedAt: toDate(row.last_completed_at as string | null),
        lastSuccessAt: toDate(row.last_success_at as string | null),
        lastFailureAt: toDate(row.last_failure_at as string | null),
        lastError: (row.last_error as string | null) ?? null,
        createdAt: new Date(String(row.created_at)),
        updatedAt: new Date(String(row.updated_at)),
      };
    },

    async updateBackupAutomation(input) {
      const current = await repo.getBackupAutomation();
      const next: BackupAutomationRecord = { ...current, ...input, id: 1, updatedAt: new Date() };
      await db()
        .prepare(
          `UPDATE backup_automation
              SET enabled = ?, cadence = ?, hour = ?, weekday = ?, retention_days = ?, max_backups = ?,
                  last_scheduled_for = ?, last_started_at = ?, last_completed_at = ?, last_success_at = ?,
                  last_failure_at = ?, last_error = ?, updated_at = ?
            WHERE id = 1`,
        )
        .bind(
          next.enabled ? 1 : 0,
          next.cadence,
          next.hour,
          next.weekday,
          next.retentionDays,
          next.maxBackups,
          next.lastScheduledFor ?? null,
          toIso(next.lastStartedAt),
          toIso(next.lastCompletedAt),
          toIso(next.lastSuccessAt),
          toIso(next.lastFailureAt),
          next.lastError ?? null,
          next.updatedAt.toISOString(),
        )
        .run();
      return next;
    },

    async getAuditConfig(): Promise<AuditConfigRecord> {
      let row = await db().prepare('SELECT * FROM audit_config WHERE id = 1').first<Record<string, unknown>>();
      if (!row) {
        const now = new Date().toISOString();
        await db()
          .prepare('INSERT OR IGNORE INTO audit_config (id, retention_days, created_at, updated_at) VALUES (1, 180, ?, ?)')
          .bind(now, now)
          .run();
        row = (await db().prepare('SELECT * FROM audit_config WHERE id = 1').first<Record<string, unknown>>())!;
      }
      return {
        id: 1,
        retentionDays: Number(row.retention_days ?? 180),
        createdAt: new Date(String(row.created_at)),
        updatedAt: new Date(String(row.updated_at)),
      };
    },

    async updateAuditConfig(input) {
      const current = await repo.getAuditConfig();
      const next: AuditConfigRecord = { ...current, ...input, id: 1, updatedAt: new Date() };
      await db()
        .prepare('UPDATE audit_config SET retention_days = ?, updated_at = ? WHERE id = 1')
        .bind(next.retentionDays, next.updatedAt.toISOString())
        .run();
      return next;
    },

    async createAuditLog(input) {
      const now = new Date().toISOString();
      const res = await db()
        .prepare(
          `INSERT INTO audit_logs (
             actor_user_id, actor_username, actor_role, action, resource_type, resource_id, resource_label,
             result, status_code, ip_address, user_agent, details_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.actorUserId ?? null,
          input.actorUsername,
          input.actorRole,
          input.action,
          input.resourceType,
          input.resourceId ?? null,
          input.resourceLabel ?? null,
          input.result,
          input.statusCode,
          input.ipAddress ?? null,
          input.userAgent ?? null,
          JSON.stringify(input.details ?? {}),
          now,
        )
        .run();
      const row = await db().prepare('SELECT * FROM audit_logs WHERE id = ?').bind(Number(res.meta.last_row_id)).first<AuditLogRow>();
      return mapAudit(row!);
    },

    async listAuditLogs(query: AuditLogQuery) {
      const clauses: string[] = [];
      const binds: unknown[] = [];
      if (query.actor) {
        clauses.push('LOWER(actor_username) LIKE ?');
        binds.push(`%${query.actor.toLowerCase()}%`);
      }
      if (query.action) { clauses.push('action = ?'); binds.push(query.action); }
      if (query.resourceType) { clauses.push('resource_type = ?'); binds.push(query.resourceType); }
      if (query.result) { clauses.push('result = ?'); binds.push(query.result); }
      if (query.from) { clauses.push('created_at >= ?'); binds.push(query.from.toISOString()); }
      if (query.to) { clauses.push('created_at <= ?'); binds.push(query.to.toISOString()); }
      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = await db()
        .prepare(`SELECT * FROM audit_logs ${whereSql} ORDER BY created_at DESC, id DESC LIMIT 2000`)
        .bind(...binds)
        .all<AuditLogRow>();
      const search = query.search?.toLowerCase();
      const filtered = (rows.results ?? [])
        .map(mapAudit)
        .filter((item) => {
          if (!search) return true;
          const values = [item.actorUsername, item.ipAddress];
          if (auditDetailsVisible(item, query.viewerId)) values.push(item.resourceLabel, item.resourceId);
          return values.some((v) => String(v || '').toLowerCase().includes(search));
        });
      const start = (query.page - 1) * query.pageSize;
      return {
        items: filtered.slice(start, start + query.pageSize),
        total: filtered.length,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async deleteAuditLogsBefore(cutoff) {
      const res = await db().prepare('DELETE FROM audit_logs WHERE created_at < ?').bind(cutoff.toISOString()).run();
      return Number(res.meta.changes ?? 0);
    },

    async listUsers() {
      const rows = await db().prepare('SELECT * FROM users ORDER BY id ASC').all<UserRow>();
      return (rows.results ?? []).map(mapUser);
    },

    async initializeAdmin(input) {
      await ensureConfigRow();
      const now = new Date().toISOString();
      const claimed = await db()
        .prepare('UPDATE app_config SET initialized_at = ? WHERE id = 1 AND initialized_at IS NULL')
        .bind(now)
        .run();
      if (!claimed.meta.changes) {
        throw httpError(409, 'Admin is already initialized');
      }
      try {
        return await repo.createUser({ ...input, role: 'admin', isOwner: true, membership: 'vip' }, false);
      } catch (err) {
        await db().prepare('UPDATE app_config SET initialized_at = NULL WHERE id = 1').run();
        throw err;
      }
    },

    async findUserById(id) {
      const row = await db().prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
      return row ? mapUser(row) : null;
    },

    async findUserByUsername(username) {
      const row = await db().prepare('SELECT * FROM users WHERE username = ?').bind(username).first<UserRow>();
      return row ? mapUser(row) : null;
    },

    async findUserByEmail(email) {
      const row = await db().prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').bind(email).first<UserRow>();
      return row ? mapUser(row) : null;
    },

    async createUser(input, isRegistration = false, proof?: RegistrationProof) {
      const config = await repo.getConfig();
      if (isRegistration && !registrationIsOpen(config)) {
        throw httpError(403, 'Registration is closed');
      }
      if (await isAddressTaken(input.username)) {
        throw httpError(409, 'Username or email already exists');
      }
      if (isRegistration) {
        assertProof(readPolicy(config), proof);
        if (proof) await consumeRegistrationProof(input.email, proof);
      }
      const now = new Date().toISOString();
      const role = isRegistration ? 'user' : input.role;
      const isOwner = isRegistration ? false : Boolean(input.isOwner);
      const emailVerifiedAt = isRegistration && proof?.digest ? now : toIso(input.emailVerifiedAt);
      let userId: number;
      try {
        const res = await db()
          .prepare(
            `INSERT INTO users (
               username, email, display_name, password_hash, role, is_owner, status, membership,
               vip_expires_at, email_verified_at, platform_permissions_json, group_memberships_json,
               attributes_json, business_rules_json, quota_overrides_json,
               llm_provider, llm_api_key, llm_model, llm_base_url, llm_reasoning_effort,
               space_ordinal_high_watermark, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          )
          .bind(
            input.username,
            input.email,
            input.displayName,
            input.passwordHash,
            role,
            isOwner ? 1 : 0,
            input.status ?? 'active',
            input.membership ?? 'standard',
            toIso(input.vipExpiresAt),
            emailVerifiedAt,
            JSON.stringify(input.platformPermissions ?? []),
            JSON.stringify(input.groupMemberships ?? []),
            JSON.stringify(input.attributes ?? {}),
            JSON.stringify(input.businessRules ?? {}),
            JSON.stringify(input.quotaOverrides ?? {}),
            input.llmProvider ?? null,
            input.llmApiKey ?? null,
            input.llmModel ?? null,
            input.llmBaseUrl ?? null,
            input.llmReasoningEffort ?? null,
            now,
            now,
          )
          .run();
        userId = Number(res.meta.last_row_id);
      } catch {
        throw httpError(409, 'Username or email already exists');
      }

      const site = defaultSite(userId, input.username);
      try {
        await db().batch([
          db()
            .prepare(
              `INSERT INTO sites (user_id, name, description, slug, background_image, background_color, font_color, search_url_template, local_search_first, guest_access_enabled, settings_json, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}', ?, ?)`,
            )
            .bind(
              userId,
              site.name,
              site.description,
              site.slug,
              site.backgroundImage ?? null,
              site.backgroundColor,
              site.fontColor,
              site.searchUrlTemplate,
              site.localSearchFirst ? 1 : 0,
              now,
              now,
            ),
          db()
            .prepare(
              `INSERT INTO spaces (user_id, ordinal, slug, name, visibility, listed, is_default, is_home, appearance_json, created_at, updated_at)
               VALUES (?, 1, '1', ?, ?, 0, 1, ?, '{}', ?, ?)`,
            )
            .bind(userId, input.displayName, isOwner ? 'legacy' : 'private', isOwner ? 1 : 0, now, now),
        ]);
      } catch (err) {
        await db().prepare('DELETE FROM users WHERE id = ?').bind(userId).run().catch(() => undefined);
        throw err;
      }

      return (await repo.findUserById(userId))!;
    },

    async updateUser(id, input, actorId) {
      const target = await repo.findUserById(id);
      if (!target) throw httpError(404, 'User not found');
      if (actorId !== undefined) {
        const actor = await repo.findUserById(actorId);
        assertUserManagement(actor, target, input);
      }
      const adminCountRow = await db()
        .prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status != 'disabled'")
        .first<{ c: number }>();
      assertAdminSurvives(target, input, Number(adminCountRow?.c ?? 0));

      const emailChanged = input.email && input.email.toLowerCase() !== target.email.toLowerCase();
      const merged: UserRecord = {
        ...target,
        ...input,
        emailVerifiedAt: emailChanged ? null : (input.emailVerifiedAt !== undefined ? input.emailVerifiedAt : target.emailVerifiedAt),
        updatedAt: new Date(),
      };

      await db()
        .prepare(
          `UPDATE users
              SET username = ?, email = ?, display_name = ?, password_hash = ?, role = ?, is_owner = ?,
                  status = ?, membership = ?, vip_expires_at = ?, email_verified_at = ?,
                  platform_permissions_json = ?, group_memberships_json = ?, attributes_json = ?,
                  business_rules_json = ?, quota_overrides_json = ?,
                  llm_provider = ?, llm_api_key = ?, llm_model = ?, llm_base_url = ?, llm_reasoning_effort = ?,
                  updated_at = ?
            WHERE id = ?`,
        )
        .bind(
          merged.username,
          merged.email,
          merged.displayName,
          merged.passwordHash,
          merged.role,
          merged.isOwner ? 1 : 0,
          merged.status ?? 'active',
          merged.membership ?? 'standard',
          toIso(merged.vipExpiresAt),
          toIso(merged.emailVerifiedAt),
          JSON.stringify(merged.platformPermissions ?? []),
          JSON.stringify(merged.groupMemberships ?? []),
          JSON.stringify(merged.attributes ?? {}),
          JSON.stringify(merged.businessRules ?? {}),
          JSON.stringify(merged.quotaOverrides ?? {}),
          merged.llmProvider ?? null,
          merged.llmApiKey ?? null,
          merged.llmModel ?? null,
          merged.llmBaseUrl ?? null,
          merged.llmReasoningEffort ?? null,
          merged.updatedAt.toISOString(),
          id,
        )
        .run();

      if (input.status === 'disabled') {
        await db().batch([
          db().prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(id),
          db().prepare('DELETE FROM api_tokens WHERE user_id = ?').bind(id),
          db().prepare('DELETE FROM mcp_tokens WHERE user_id = ?').bind(id),
          db().prepare('DELETE FROM mcp_grants WHERE user_id = ?').bind(id),
        ]);
      }

      return (await repo.findUserById(id))!;
    },

    async revokeUserSessions(id, actorId) {
      const target = await repo.findUserById(id);
      if (!target) throw httpError(404, 'User not found');
      const actor = await repo.findUserById(actorId);
      assertUserManagement(actor, target);
      if (target.isOwner) throw httpError(409, 'The site owner is protected');
      await db().prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(id).run();
    },

    async deleteUser(id, actorId) {
      const target = await repo.findUserById(id);
      if (!target) throw httpError(404, 'User not found');
      if (actorId !== undefined) {
        const actor = await repo.findUserById(actorId);
        assertUserManagement(actor, target);
      }
      const adminCountRow = await db()
        .prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status != 'disabled'")
        .first<{ c: number }>();
      assertAdminSurvives(target, null, Number(adminCountRow?.c ?? 0));
      await db().batch([
        db().prepare('DELETE FROM links_fts WHERE user_id = ?').bind(id),
        db().prepare('DELETE FROM users WHERE id = ?').bind(id),
      ]);
    },

    async getSite(userId) {
      const row = await db().prepare('SELECT * FROM sites WHERE user_id = ?').bind(userId).first<SiteRow>();
      return row ? mapSite(row) : null;
    },

    async getSiteBySlug(slug) {
      const row = await db().prepare('SELECT * FROM sites WHERE slug = ?').bind(slug).first<SiteRow>();
      if (!row) return null;
      const user = await repo.findUserById(row.user_id);
      return user ? { ...mapSite(row), user } : null;
    },

    async updateSite(userId, input, context) {
      if (context && (context.userId !== userId || (await activeSpace(context)).ordinal !== 1)) {
        throw spaceNotFound();
      }
      const current = await repo.getSite(userId);
      if (input.slug && input.slug !== current?.slug && (await isAddressTaken(input.slug, userId))) {
        throw httpError(409, 'This site address is already in use');
      }
      const now = new Date();
      if (!current) {
        const created = { ...defaultSite(userId, input.slug || `user-${userId}`), ...input, userId, updatedAt: now };
        await db()
          .prepare(
            `INSERT INTO sites (user_id, name, description, slug, background_image, background_color, font_color, search_url_template, local_search_first, guest_access_enabled, guest_access_password_hash, settings_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            userId,
            created.name,
            created.description,
            created.slug,
            created.backgroundImage ?? null,
            created.backgroundColor,
            created.fontColor,
            created.searchUrlTemplate,
            created.localSearchFirst ? 1 : 0,
            created.guestAccessEnabled ? 1 : 0,
            created.guestAccessPasswordHash ?? null,
            JSON.stringify(created.settings ?? {}),
            now.toISOString(),
            now.toISOString(),
          )
          .run();
        return (await repo.getSite(userId))!;
      }
      const merged: SiteRecord = { ...current, ...input, id: current.id, userId, updatedAt: now };
      await db()
        .prepare(
          `UPDATE sites
              SET name = ?, description = ?, slug = ?, background_image = ?, background_color = ?, font_color = ?,
                  search_url_template = ?, local_search_first = ?, guest_access_enabled = ?, guest_access_password_hash = ?,
                  settings_json = ?, updated_at = ?
            WHERE user_id = ?`,
        )
        .bind(
          merged.name,
          merged.description,
          merged.slug,
          merged.backgroundImage ?? null,
          merged.backgroundColor,
          merged.fontColor,
          merged.searchUrlTemplate,
          merged.localSearchFirst ? 1 : 0,
          merged.guestAccessEnabled ? 1 : 0,
          merged.guestAccessPasswordHash ?? null,
          JSON.stringify(merged.settings ?? {}),
          now.toISOString(),
          userId,
        )
        .run();
      return (await repo.getSite(userId))!;
    },

    async listSpaces(userId) {
      const rows = await db().prepare('SELECT * FROM spaces WHERE user_id = ? ORDER BY ordinal ASC').bind(userId).all<SpaceRow>();
      return (rows.results ?? []).map(mapSpace);
    },

    async getSpace(scope) {
      return findActiveSpace(scope, false);
    },

    async getInitialSpace(userId) {
      const row = await db()
        .prepare('SELECT * FROM spaces WHERE user_id = ? AND ordinal = 1 AND archived_at IS NULL LIMIT 1')
        .bind(userId)
        .first<SpaceRow>();
      return row ? mapSpace(row) : null;
    },

    async getSpaceByLegacySlug(slug) {
      const row = await db().prepare('SELECT * FROM spaces WHERE legacy_slug = ? LIMIT 1').bind(slug).first<SpaceRow>();
      return row ? mapSpace(row) : null;
    },

    async findUserByAddress(address) {
      const row = await db().prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1').bind(address).first<UserRow>();
      return row ? mapUser(row) : null;
    },

    async occupiedAddresses(slugs) {
      if (!slugs.length) return new Set<string>();
      const lowered = [...new Set(slugs.map((s) => s.toLowerCase()))];
      const placeholders = lowered.map(() => '?').join(', ');
      const [u, s, sp] = await Promise.all([
        db().prepare(`SELECT LOWER(username) AS v FROM users WHERE LOWER(username) IN (${placeholders})`).bind(...lowered).all<{ v: string }>(),
        db().prepare(`SELECT LOWER(slug) AS v FROM sites WHERE LOWER(slug) IN (${placeholders})`).bind(...lowered).all<{ v: string }>(),
        db().prepare(`SELECT LOWER(legacy_slug) AS v FROM spaces WHERE LOWER(legacy_slug) IN (${placeholders})`).bind(...lowered).all<{ v: string }>(),
      ]);
      const taken = new Set<string>();
      for (const row of [...(u.results ?? []), ...(s.results ?? []), ...(sp.results ?? [])]) {
        if (row.v) taken.add(row.v);
      }
      return new Set(slugs.filter((slug) => taken.has(slug.toLowerCase())));
    },

    async getOwnerSpaceBySlug(slug) {
      return getOwnerSpaceBySlugInternal(slug, false);
    },

    async getHomeSpace() {
      const row = await db()
        .prepare(
          `SELECT s.* FROM spaces s JOIN users u ON u.id = s.user_id
            WHERE s.is_home = 1 AND s.archived_at IS NULL AND u.is_owner = 1 AND u.status != 'disabled'
            LIMIT 1`,
        )
        .first<SpaceRow>();
      return row ? mapSpace(row) : null;
    },

    async createSpace(userId, input) {
      const userRow = await db().prepare('SELECT * FROM users WHERE id = ? AND status != ?').bind(userId, 'disabled').first<UserRow>();
      if (!userRow) throw spaceNotFound();
      const user = mapUser(userRow);
      const policy = await getAccessPolicyInternal();
      const limit = computeAccess(user, policy).quotas.spaces.limit;

      const countAll = await db().prepare('SELECT COUNT(*) AS c, COALESCE(MAX(ordinal), 0) AS max_ord FROM spaces WHERE user_id = ?').bind(userId).first<{ c: number; max_ord: number }>();
      if (Number(countAll?.c ?? 0) >= hardLimits.spaces) {
        throw httpError(409, 'Space storage limit reached', 'QUOTA_EXCEEDED');
      }

      const ordinal = Math.max(Number(countAll?.max_ord ?? 0), Number(userRow.space_ordinal_high_watermark ?? 1)) + 1;
      const slug = input.slug ?? String(ordinal);
      if (user.isOwner && input.slug) {
        if (isReservedSlug(slug) || (await repo.occupiedAddresses([slug])).has(slug)) {
          throw httpError(409, 'Space address is reserved or already in use');
        }
      }

      const now = new Date().toISOString();
      try {
        const res = await db()
          .prepare(
            `INSERT INTO spaces (user_id, ordinal, slug, name, visibility, listed, is_default, is_home, appearance_json, created_at, updated_at)
             SELECT ?, ?, ?, ?, 'private', 0, 0, 0, '{}', ?, ?
             WHERE (SELECT COUNT(*) FROM spaces WHERE user_id = ? AND archived_at IS NULL) < ?`,
          )
          .bind(userId, ordinal, slug, input.name, now, now, userId, limit)
          .run();
        if (!res.meta.changes) {
          throw httpError(409, `Quota exceeded: spaces (${limit})`, 'QUOTA_EXCEEDED');
        }
        await db()
          .prepare('UPDATE users SET space_ordinal_high_watermark = MAX(space_ordinal_high_watermark, ?) WHERE id = ?')
          .bind(ordinal, userId)
          .run();
        const created = await db().prepare('SELECT * FROM spaces WHERE id = ?').bind(Number(res.meta.last_row_id)).first<SpaceRow>();
        return mapSpace(created!);
      } catch (err) {
        if (err && typeof err === 'object' && 'statusCode' in err) throw err;
        throw httpError(409, 'Space address is already in use');
      }
    },

    async updateSpace(context, patch: SpacePatch) {
      const [spaceRow, userRow] = await Promise.all([
        db().prepare('SELECT * FROM spaces WHERE id = ? AND user_id = ?').bind(context.spaceId, context.userId).first<SpaceRow>(),
        db().prepare('SELECT * FROM users WHERE id = ? AND status != ?').bind(context.userId, 'disabled').first<UserRow>(),
      ]);
      if (!spaceRow || !userRow) throw spaceNotFound();
      const space = mapSpace(spaceRow);
      const user = mapUser(userRow);
      assertSpacePatch(space, patch, user);

      const changes = spaceChanges(space, patch);
      const now = new Date().toISOString();

      // Atomic quota-checked unarchive! If two archived spaces restore concurrently with 1 slot left, at most 1 succeeds.
      if (space.archivedAt && patch.archived === false) {
        const policy = await getAccessPolicyInternal();
        const limit = computeAccess(user, policy).quotas.spaces.limit;
        const res = await db()
          .prepare(
            `UPDATE spaces
                SET name = ?, visibility = ?, listed = ?, archived_at = NULL, updated_at = ?
              WHERE id = ? AND user_id = ? AND archived_at IS NOT NULL
                AND (SELECT COUNT(*) FROM spaces WHERE user_id = ? AND archived_at IS NULL) < ?`,
          )
          .bind(changes.name, changes.visibility, changes.listed ? 1 : 0, now, space.id, user.id, user.id, limit)
          .run();
        if (!res.meta.changes) {
          throw httpError(409, `Quota exceeded: spaces (${limit})`, 'QUOTA_EXCEEDED');
        }
        if (patch.makeDefault) {
          await db().batch([
            db().prepare('UPDATE spaces SET is_default = 0 WHERE user_id = ? AND is_default = 1 AND id != ?').bind(user.id, space.id),
            db().prepare('UPDATE spaces SET is_default = 1, updated_at = ? WHERE id = ? AND user_id = ?').bind(now, space.id, user.id),
          ]);
        }
        if (patch.makeHome) {
          await db().batch([
            db().prepare('UPDATE spaces SET is_home = 0 WHERE is_home = 1 AND id != ?').bind(space.id),
            db().prepare('UPDATE spaces SET is_home = 1, updated_at = ? WHERE id = ? AND user_id = ?').bind(now, space.id, user.id),
          ]);
        }
        const updated = await db().prepare('SELECT * FROM spaces WHERE id = ?').bind(space.id).first<SpaceRow>();
        return mapSpace(updated!);
      }

      const statements: D1PreparedStatement[] = [];
      if (patch.makeDefault && !space.isDefault) {
        statements.push(db().prepare('UPDATE spaces SET is_default = 0 WHERE user_id = ? AND is_default = 1').bind(user.id));
      }
      if (patch.makeHome && !space.isHome) {
        statements.push(db().prepare('UPDATE spaces SET is_home = 0 WHERE is_home = 1'));
      }
      statements.push(
        db()
          .prepare(
            `UPDATE spaces
                SET name = ?, visibility = ?, listed = ?, is_default = ?, is_home = ?, archived_at = ?, updated_at = ?
              WHERE id = ? AND user_id = ?`,
          )
          .bind(
            changes.name,
            changes.visibility,
            changes.listed ? 1 : 0,
            changes.isDefault ? 1 : 0,
            changes.isHome ? 1 : 0,
            toIso(changes.archivedAt),
            now,
            space.id,
            user.id,
          ),
      );
      await db().batch(statements);
      const updated = await db().prepare('SELECT * FROM spaces WHERE id = ?').bind(space.id).first<SpaceRow>();
      return mapSpace(updated!);
    },

    async updateSpaceAppearance(context, appearance) {
      const space = await activeSpace(context);
      const next = { ...space.appearance, ...appearance };
      const now = new Date().toISOString();
      await db()
        .prepare('UPDATE spaces SET appearance_json = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .bind(JSON.stringify(next), now, space.id, space.userId)
        .run();
      const updated = await db().prepare('SELECT * FROM spaces WHERE id = ?').bind(space.id).first<SpaceRow>();
      return mapSpace(updated!);
    },

    async listFolders(scope) {
      const space = await activeSpace(scope);
      const rows = await db()
        .prepare('SELECT * FROM folders WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC')
        .bind(space.userId, space.id)
        .all<FolderRow>();
      return (rows.results ?? []).map(mapFolder);
    },

    async getFolder(scope, id) {
      const space = await activeSpace(scope);
      const row = await db()
        .prepare('SELECT * FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(id, space.userId, space.id)
        .first<FolderRow>();
      return row ? mapFolder(row) : null;
    },

    async createFolder(input) {
      const space = await activeSpace(input.spaceId === undefined ? input.userId : { userId: input.userId, spaceId: input.spaceId });
      if (input.parentId) {
        const parent = await db()
          .prepare('SELECT id FROM folders WHERE id = ? AND user_id = ? AND space_id = ?')
          .bind(input.parentId, space.userId, space.id)
          .first();
        if (!parent) throw httpError(400, 'Parent folder not found');
      }
      const userRow = await db().prepare('SELECT * FROM users WHERE id = ?').bind(space.userId).first<UserRow>();
      const policy = await getAccessPolicyInternal();
      const limit = computeAccess(mapUser(userRow!), policy).quotas.folders.limit;
      const now = new Date().toISOString();
      const res = await db()
        .prepare(
          `INSERT INTO folders (user_id, space_id, parent_id, name, icon, description, sort_order, password_hash, password_hint, visibility, is_inbox, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COUNT(*) FROM folders WHERE user_id = ? AND space_id = ?) < ?`,
        )
        .bind(
          space.userId,
          space.id,
          input.parentId ?? null,
          input.name,
          input.icon ?? null,
          input.description ?? null,
          input.sortOrder ?? 0,
          input.passwordHash ?? null,
          input.passwordHint ?? null,
          input.visibility ?? 'inherited',
          input.isInbox ? 1 : 0,
          now,
          now,
          space.userId,
          space.id,
          limit,
        )
        .run();
      if (!res.meta.changes) {
        throw httpError(409, `Quota exceeded: folders (${limit})`, 'QUOTA_EXCEEDED');
      }
      const created = await db().prepare('SELECT * FROM folders WHERE id = ?').bind(Number(res.meta.last_row_id)).first<FolderRow>();
      return mapFolder(created!);
    },

    async updateFolder(scope, id, input) {
      const space = await activeSpace(scope);
      const all = await repo.listFolders(spaceContext(space));
      const byId = new Map(all.map((f) => [f.id, f]));
      const folder = byId.get(id);
      if (!folder) throw httpError(404, 'Folder not found');

      const { id: _id, userId: _u, spaceId: _s, isInbox: _inbox, ...changes } = input;
      if (folder.isInbox) delete changes.visibility;
      const seen = new Set([id]);
      for (let parentId = changes.parentId; parentId; ) {
        const parent = byId.get(parentId);
        if (!parent || seen.has(parentId)) throw httpError(400, 'Invalid folder hierarchy');
        seen.add(parentId);
        parentId = parent.parentId;
      }

      const merged = { ...folder, ...changes, updatedAt: new Date() };
      await db()
        .prepare(
          `UPDATE folders
              SET parent_id = ?, name = ?, icon = ?, description = ?, sort_order = ?,
                  password_hash = ?, password_hint = ?, visibility = ?, updated_at = ?
            WHERE id = ? AND user_id = ? AND space_id = ?`,
        )
        .bind(
          merged.parentId ?? null,
          merged.name,
          merged.icon ?? null,
          merged.description ?? null,
          merged.sortOrder,
          merged.passwordHash ?? null,
          merged.passwordHint ?? null,
          merged.visibility ?? 'inherited',
          merged.updatedAt.toISOString(),
          id,
          space.userId,
          space.id,
        )
        .run();
      return (await repo.getFolder(spaceContext(space), id))!;
    },

    async reorderFolders(scope, ids) {
      const space = await activeSpace(scope);
      const folders = await repo.listFolders(spaceContext(space));
      const owned = new Set(folders.map((f) => f.id));
      if (ids.some((id) => !owned.has(id))) throw httpError(404, 'Folder not found');
      if (!ids.length) return;
      const now = new Date().toISOString();
      await db().batch(
        ids.map((id, index) =>
          db()
            .prepare('UPDATE folders SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ? AND space_id = ?')
            .bind((ids.length - index) * 10, now, id, space.userId, space.id),
        ),
      );
    },

    async deleteFolder(scope, id) {
      await repo.deleteFolders(scope, [id]);
    },

    async deleteFolders(scope, rootIds) {
      const space = await activeSpace(scope);
      const allFolders = await repo.listFolders(spaceContext(space));
      assertOwnedIds(rootIds, allFolders.filter((f) => rootIds.includes(f.id)).map((f) => f.id), 'Folder');
      const allLinks = await repo.listLinks(spaceContext(space));
      const roots = topLevelFolderIds(allFolders, rootIds);
      const deletedFolderIds = new Set<number>();
      const deletedLinkIds: number[] = [];
      const now = new Date().toISOString();

      for (const rootId of roots) {
        const treeIds = new Set(collectFolderIds(allFolders, rootId));
        const root = allFolders.find((f) => f.id === rootId);
        if (!root) continue;
        const treeFolders = allFolders.filter((f) => treeIds.has(f.id));
        const treeLinks = allLinks.filter((l) => treeIds.has(l.folderId));
        await db()
          .prepare(
            `INSERT INTO trash_items (id, user_id, space_id, kind, entity_id, label, payload_json, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            randomUUID(),
            space.userId,
            space.id,
            root.parentId ? 'folder' : 'notab',
            root.id,
            root.name,
            JSON.stringify({ folders: treeFolders, links: treeLinks }),
            now,
          )
          .run();
        treeIds.forEach((fid) => deletedFolderIds.add(fid));
        treeLinks.forEach((l) => deletedLinkIds.push(l.id));
      }

      await deleteFts(deletedLinkIds);
      if (deletedFolderIds.size) {
        const ids = [...deletedFolderIds];
        const placeholders = ids.map(() => '?').join(', ');
        await db().prepare(`DELETE FROM folders WHERE user_id = ? AND space_id = ? AND id IN (${placeholders})`).bind(space.userId, space.id, ...ids).run();
      }
    },

    async importBookmarkPlan(scope, plan: BookmarkImportPlan) {
      const space = await activeSpace(scope);
      const [existingFolders, existingLinks, userRow] = await Promise.all([
        repo.listFolders(spaceContext(space)),
        repo.listLinks(spaceContext(space)),
        db().prepare('SELECT * FROM users WHERE id = ?').bind(space.userId).first<UserRow>(),
      ]);
      const existingUrls = new Set(existingLinks.map((l) => l.url.toLowerCase()));
      const newLinks = plan.links.filter((item) => {
        const key = item.url.toLowerCase();
        if (existingUrls.has(key)) return false;
        existingUrls.add(key);
        return true;
      });
      const known = new Set<string>();
      for (const folder of plan.folders) {
        if (folder.parentKey && !known.has(folder.parentKey)) throw new Error('Import parent is missing');
        known.add(folder.key);
      }
      const existingFolderIds = new Set(existingFolders.map((f) => f.id));
      for (const link of plan.links) {
        if (link.folderKey ? !known.has(link.folderKey) : !existingFolderIds.has(Number(link.folderId))) {
          throw httpError(404, 'Folder not found');
        }
      }
      await checkSpaceQuota(space, 'folders', plan.folders.length);
      await checkSpaceQuota(space, 'bookmarks', newLinks.length);

      const user = mapUser(userRow!);
      const policy = await getAccessPolicyInternal();
      const idByKey = new Map<string, number>();
      for (const item of plan.folders) {
        const folder = await repo.createFolder({
          ...spaceContext(space),
          parentId: item.parentKey ? idByKey.get(item.parentKey) ?? null : null,
          name: item.name,
          icon: item.icon,
          description: '',
          sortOrder: item.sortOrder,
        });
        idByKey.set(item.key, folder.id);
      }
      for (const item of newLinks) {
        const folderId = resolveImportFolderId(item, idByKey);
        await insertLinkAtomic(space, user, policy, folderId, importLinkFields(item));
      }
      return { folders: plan.folders.length, links: newLinks.length };
    },

    async listLinks(scope) {
      const space = await activeSpace(scope);
      const rows = await db()
        .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? ORDER BY sort_order DESC, id ASC')
        .bind(space.userId, space.id)
        .all<LinkRow>();
      return (rows.results ?? []).map(mapLink);
    },

    async getLink(scope, id) {
      const space = await activeSpace(scope);
      const row = await db()
        .prepare('SELECT * FROM links WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(id, space.userId, space.id)
        .first<LinkRow>();
      return row ? mapLink(row) : null;
    },

    async getLinksByIds(scope, ids) {
      if (!ids.length) return [];
      const space = await activeSpace(scope);
      const unique = [...new Set(ids)];
      const placeholders = unique.map(() => '?').join(', ');
      const rows = await db()
        .prepare(`SELECT * FROM links WHERE user_id = ? AND space_id = ? AND id IN (${placeholders}) ORDER BY sort_order DESC, id ASC`)
        .bind(space.userId, space.id, ...unique)
        .all<LinkRow>();
      return (rows.results ?? []).map(mapLink);
    },

    async listFolderLinks(scope, folderId) {
      const space = await activeSpace(scope);
      const rows = await db()
        .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? AND folder_id = ? ORDER BY sort_order DESC, id ASC')
        .bind(space.userId, space.id, folderId)
        .all<LinkRow>();
      return (rows.results ?? []).map(mapLink);
    },

    async findLinkByUrl(scope, url) {
      const space = await activeSpace(scope);
      const row = await db()
        .prepare('SELECT * FROM links WHERE user_id = ? AND space_id = ? AND url = ? ORDER BY id ASC LIMIT 1')
        .bind(space.userId, space.id, url)
        .first<LinkRow>();
      return row ? mapLink(row) : null;
    },

    async listTags(scope): Promise<TagSummary[]> {
      const links = await repo.listLinks(scope);
      const counts = new Map<string, number>();
      for (const link of links) {
        for (const tag of link.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    },

    async listLinksWithTag(scope, tag) {
      const links = await repo.listLinks(scope);
      return links.filter((l) => l.tags?.includes(tag));
    },

    async searchLinks(scope, query: string, options: LinkSearchOptions): Promise<LinkSearchHit[]> {
      const space = await activeSpace(scope);
      const terms = linkSearchTerms(query);
      if (!terms.length) return [];
      const phrase = query.trim().toLowerCase();
      const { ftsQuery } = buildFtsMatchQuery(query);
      const likeClauses = terms.map(() => `l.search_text LIKE ? ESCAPE '\\'`).join(' AND ');
      const likeParams = terms.map((term) => `%${escapeSqlLike(term)}%`);

      let candidates: LinkRow[];
      if (ftsQuery) {
        const res = await db()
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
              LIMIT 500`,
          )
          .bind(ftsQuery, space.userId, space.id, space.userId, space.id, ...likeParams)
          .all<LinkRow>();
        candidates = res.results ?? [];
      } else {
        const res = await db()
          .prepare(
            `SELECT l.*
               FROM links l
              WHERE l.user_id = ?
                AND l.space_id = ?
                AND ${likeClauses}
              LIMIT 500`,
          )
          .bind(space.userId, space.id, ...likeParams)
          .all<LinkRow>();
        candidates = res.results ?? [];
      }

      const allowedFolders = options.folderIds ? new Set(options.folderIds) : null;
      return candidates
        .map(mapLink)
        .filter((link) => !allowedFolders || allowedFolders.has(link.folderId))
        .filter((link) => options.tag === undefined || (link.tags ?? []).includes(options.tag))
        .filter((link) => {
          if (options.health === 'issues') return hasLinkIssue(link);
          if (options.health === 'ignored') return link.healthCheckEnabled === false;
          if (options.health === 'unchecked') return link.healthCheckEnabled !== false && link.healthStatus == null;
          return !options.health || link.healthStatus === options.health;
        })
        .map((link) => {
          const haystack = `${link.name}\n${link.url}\n${link.description || ''}`.toLowerCase();
          return {
            ...link,
            score: (link.name.toLowerCase().startsWith(phrase) ? 1 : 0) + (haystack.includes(phrase) ? 0.5 : 0),
          };
        })
        .sort((a, b) => b.score - a.score || (b.clickCount || 0) - (a.clickCount || 0) || a.id - b.id)
        .slice(0, options.limit);
    },

    async saveBookmark(scope, input) {
      const space = await activeSpace(scope);
      return saveInSpace(space, input);
    },

    async createLink(input) {
      const folder = await db().prepare('SELECT user_id, space_id FROM folders WHERE id = ?').bind(input.folderId).first<{ user_id: number; space_id: number }>();
      if (!folder) throw httpError(404, 'Folder not found');
      return (await repo.saveBookmark({ userId: folder.user_id, spaceId: folder.space_id }, { folderId: input.folderId, link: input, allowDuplicate: true })).link;
    },

    async updateLink(scope, id, input) {
      const space = await activeSpace(scope);
      const current = await repo.getLink(spaceContext(space), id);
      if (!current) throw httpError(404, 'Link not found');
      if (input.folderId !== undefined) {
        const folder = await repo.getFolder(spaceContext(space), input.folderId);
        if (!folder) throw httpError(404, 'Folder not found');
      }
      const { id: _id, ...changes } = input;
      const merged: LinkRecord = { ...current, ...changes, updatedAt: new Date() };
      const tags = merged.tags ?? [];
      const searchText = buildSearchText({
        name: merged.name,
        url: merged.url,
        description: merged.description ?? null,
        tags,
      });
      await db()
        .prepare(
          `UPDATE links
              SET folder_id = ?, name = ?, url = ?, url_normalized = ?, icon = ?, description = ?, sort_order = ?,
                  health_check_enabled = ?, health_status = ?, health_status_code = ?, health_reason = ?,
                  health_final_url = ?, health_checked_at = ?, tags_json = ?, search_text = ?, updated_at = ?
            WHERE id = ? AND user_id = ? AND space_id = ?`,
        )
        .bind(
          merged.folderId,
          merged.name,
          merged.url,
          merged.url.toLowerCase(),
          merged.icon ?? null,
          merged.description ?? null,
          merged.sortOrder,
          merged.healthCheckEnabled === false ? 0 : 1,
          merged.healthStatus ?? null,
          merged.healthStatusCode ?? null,
          merged.healthReason ?? null,
          merged.healthFinalUrl ?? null,
          toIso(merged.healthCheckedAt),
          JSON.stringify(tags),
          searchText,
          merged.updatedAt.toISOString(),
          id,
          space.userId,
          space.id,
        )
        .run();
      await upsertFts(id, space.userId, space.id, searchText);
      return (await repo.getLink(spaceContext(space), id))!;
    },

    async updateLinkHealth(scope, updates: LinkHealthUpdate[]) {
      const space = await activeSpace(scope);
      for (const u of updates) {
        await db()
          .prepare(
            `UPDATE links
                SET health_status = ?, health_status_code = ?, health_reason = ?, health_final_url = ?, health_checked_at = ?
              WHERE id = ? AND user_id = ? AND space_id = ? AND url = ? AND health_check_enabled = 1`,
          )
          .bind(
            u.status,
            u.statusCode ?? null,
            u.reason ?? null,
            u.finalUrl ?? null,
            u.checkedAt.toISOString(),
            u.id,
            space.userId,
            space.id,
            u.url,
          )
          .run();
      }
    },

    async recordLinkClick(scope, id) {
      const space = await activeSpace(scope);
      const res = await db()
        .prepare('UPDATE links SET click_count = click_count + 1, last_clicked_at = ? WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(new Date().toISOString(), id, space.userId, space.id)
        .run();
      return Number(res.meta.changes ?? 0) > 0;
    },

    async reorderLinks(scope, ids) {
      const space = await activeSpace(scope);
      const owned = await repo.getLinksByIds(spaceContext(space), ids);
      assertOwnedIds(ids, owned.map((l) => l.id), 'Link');
      if (!ids.length) return;
      const now = new Date().toISOString();
      await db().batch(
        ids.map((id, index) =>
          db()
            .prepare('UPDATE links SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ? AND space_id = ?')
            .bind((ids.length - index) * 10, now, id, space.userId, space.id),
        ),
      );
    },

    async moveLink(scope, id, targetFolderId, sourceIds, targetIds) {
      const space = await activeSpace(scope);
      const link = await repo.getLink(spaceContext(space), id);
      if (!link) throw httpError(404, 'Link not found');
      const targetFolder = await repo.getFolder(spaceContext(space), targetFolderId);
      if (!targetFolder) throw httpError(404, 'Folder not found');
      if (link.folderId === targetFolderId) throw httpError(400, 'Bookmark already belongs to target folder');

      const all = await repo.listLinks(spaceContext(space));
      const expectedSource = all.filter((l) => l.folderId === link.folderId && l.id !== id).map((l) => l.id);
      const expectedTarget = [...all.filter((l) => l.folderId === targetFolderId).map((l) => l.id), id];
      assertExactIds(sourceIds, expectedSource);
      assertExactIds(targetIds, expectedTarget);

      const now = new Date().toISOString();
      const stmts: D1PreparedStatement[] = [
        db().prepare('UPDATE links SET folder_id = ?, updated_at = ? WHERE id = ? AND user_id = ? AND space_id = ?').bind(targetFolderId, now, id, space.userId, space.id),
        ...sourceIds.map((linkId, index) =>
          db().prepare('UPDATE links SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ? AND space_id = ?').bind((sourceIds.length - index) * 10, now, linkId, space.userId, space.id),
        ),
        ...targetIds.map((linkId, index) =>
          db().prepare('UPDATE links SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ? AND space_id = ?').bind((targetIds.length - index) * 10, now, linkId, space.userId, space.id),
        ),
      ];
      await db().batch(stmts);
      return (await repo.getLink(spaceContext(space), id))!;
    },

    async bulkMoveLinks(scope, ids, folderId, sortOrders) {
      const space = await activeSpace(scope);
      const folder = await repo.getFolder(spaceContext(space), folderId);
      if (!folder) throw httpError(404, 'Folder not found');
      const owned = await repo.getLinksByIds(spaceContext(space), ids);
      assertOwnedIds(ids, owned.map((l) => l.id), 'Link');
      await checkSpaceQuota(space, 'batch', ids.length);
      if (!ids.length) return;
      const now = new Date().toISOString();
      await db().batch(
        ids.map((id, index) =>
          db()
            .prepare('UPDATE links SET folder_id = ?, sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ? AND space_id = ?')
            .bind(folderId, sortOrders[index] ?? 0, now, id, space.userId, space.id),
        ),
      );
    },

    async deleteLink(scope, id) {
      await repo.deleteLinks(scope, [id]);
    },

    async deleteLinks(scope, ids) {
      const space = await activeSpace(scope);
      const owned = await repo.getLinksByIds(spaceContext(space), ids);
      assertOwnedIds(ids, owned.map((l) => l.id), 'Link');
      if (ids.length > 1) await checkSpaceQuota(space, 'batch', ids.length);
      if (!owned.length) return;
      const now = new Date().toISOString();
      const stmts: D1PreparedStatement[] = owned.map((link) =>
        db()
          .prepare(
            'INSERT INTO trash_items (id, user_id, space_id, kind, entity_id, label, payload_json, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .bind(randomUUID(), space.userId, space.id, 'bookmark', link.id, link.name, JSON.stringify({ link }), now),
      );
      const placeholders = owned.map(() => '?').join(', ');
      stmts.push(
        db()
          .prepare(`DELETE FROM links WHERE user_id = ? AND space_id = ? AND id IN (${placeholders})`)
          .bind(space.userId, space.id, ...owned.map((l) => l.id)),
      );
      await db().batch(stmts);
      await deleteFts(owned.map((l) => l.id));
    },

    async listTrashItems(scope, options: TrashListOptions) {
      const space = await activeSpace(scope);
      const after = options.cursor ? decodeTrashCursor(options.cursor) : null;
      const totalRow = await db()
        .prepare('SELECT COUNT(*) AS c FROM trash_items WHERE user_id = ? AND space_id = ?')
        .bind(space.userId, space.id)
        .first<{ c: number }>();
      const sql = after
        ? `SELECT id, user_id, space_id, kind, entity_id, label, deleted_at FROM trash_items
            WHERE user_id = ? AND space_id = ? AND (deleted_at < ? OR (deleted_at = ? AND id < ?))
            ORDER BY deleted_at DESC, id DESC LIMIT ?`
        : `SELECT id, user_id, space_id, kind, entity_id, label, deleted_at FROM trash_items
            WHERE user_id = ? AND space_id = ?
            ORDER BY deleted_at DESC, id DESC LIMIT ?`;
      const binds = after
        ? [space.userId, space.id, after.deletedAt.toISOString(), after.deletedAt.toISOString(), after.id, options.limit + 1]
        : [space.userId, space.id, options.limit + 1];
      const rows = await db().prepare(sql).bind(...binds).all<TrashRow>();
      const summaries: TrashItemSummary[] = (rows.results ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        spaceId: r.space_id,
        kind: r.kind,
        entityId: r.entity_id,
        label: r.label,
        deletedAt: new Date(r.deleted_at),
      }));
      return trashPage(summaries, options.limit, Number(totalRow?.c ?? 0));
    },

    async restoreTrashItem(scope, id) {
      const space = await activeSpace(scope);
      const row = await db()
        .prepare('SELECT * FROM trash_items WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(id, space.userId, space.id)
        .first<TrashRow>();
      if (!row) throw httpError(404, 'Trash item not found');
      const item: TrashItemRecord = {
        id: row.id,
        userId: row.user_id,
        spaceId: row.space_id,
        kind: row.kind,
        entityId: row.entity_id,
        label: row.label,
        payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
        deletedAt: new Date(row.deleted_at),
      };

      const insertLinkRow = async (link: LinkRecord) => {
        const tags = link.tags ?? [];
        const searchText = buildSearchText({ name: link.name, url: link.url, description: link.description ?? null, tags });
        await db()
          .prepare(
            `INSERT INTO links (
               id, user_id, space_id, folder_id, name, url, url_normalized, icon, description, sort_order,
               health_check_enabled, health_status, health_status_code, health_reason, health_final_url, health_checked_at,
               click_count, last_clicked_at, tags_json, search_text, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            link.id,
            space.userId,
            space.id,
            link.folderId,
            link.name,
            link.url,
            link.url.toLowerCase(),
            link.icon ?? null,
            link.description ?? null,
            link.sortOrder ?? 0,
            link.healthCheckEnabled === false ? 0 : 1,
            link.healthStatus ?? null,
            link.healthStatusCode ?? null,
            link.healthReason ?? null,
            link.healthFinalUrl ?? null,
            toIso(link.healthCheckedAt),
            link.clickCount ?? 0,
            toIso(link.lastClickedAt),
            JSON.stringify(tags),
            searchText,
            link.createdAt.toISOString(),
            link.updatedAt.toISOString(),
          )
          .run();
        await upsertFts(link.id, space.userId, space.id, searchText);
      };

      if (item.kind === 'bookmark') {
        const link = reviveLinkRecord(item.payload.link);
        if (!(await repo.getFolder(spaceContext(space), link.folderId))) {
          throw httpError(409, 'Restore the original folder first');
        }
        const exists = await db().prepare('SELECT id FROM links WHERE id = ?').bind(link.id).first();
        if (exists) throw httpError(409, 'Bookmark already exists');
        await checkSpaceQuota(space, 'bookmarks', 1);
        await insertLinkRow(link);
      } else {
        const folders = reviveFolderRecords(item.payload.folders);
        const links = reviveLinkRecords(item.payload.links);
        const root = folders.find((f) => f.id === item.entityId);
        if (!root) throw httpError(409, 'Invalid trash snapshot');
        if (root.parentId && !(await repo.getFolder(spaceContext(space), root.parentId))) {
          throw httpError(409, 'Restore the parent NoTab first');
        }
        await checkSpaceQuota(space, 'folders', folders.length);
        await checkSpaceQuota(space, 'bookmarks', links.length);
        // Order parents before children so foreign key references succeed.
        const sortedFolders: FolderRecord[] = [];
        const remaining = new Map(folders.map((f) => [f.id, f]));
        while (remaining.size) {
          let progressed = false;
          for (const [fid, f] of remaining) {
            if (!f.parentId || !remaining.has(f.parentId)) {
              sortedFolders.push(f);
              remaining.delete(fid);
              progressed = true;
            }
          }
          if (!progressed) throw httpError(409, 'Invalid trash snapshot');
        }
        try {
          for (const f of sortedFolders) {
            await db()
              .prepare(
                `INSERT INTO folders (id, user_id, space_id, parent_id, name, icon, description, sort_order, password_hash, password_hint, visibility, is_inbox, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .bind(
                f.id,
                space.userId,
                space.id,
                f.parentId ?? null,
                f.name,
                f.icon ?? null,
                f.description ?? null,
                f.sortOrder ?? 0,
                f.passwordHash ?? null,
                f.passwordHint ?? null,
                f.visibility ?? 'inherited',
                f.isInbox ? 1 : 0,
                f.createdAt.toISOString(),
                f.updatedAt.toISOString(),
              )
              .run();
          }
          for (const l of links) await insertLinkRow(l);
        } catch {
          throw httpError(409, 'Folder or bookmark already exists');
        }
      }

      await db().prepare('DELETE FROM trash_items WHERE id = ? AND user_id = ? AND space_id = ?').bind(id, space.userId, space.id).run();
      return item;
    },

    async permanentlyDeleteTrashItem(scope, id) {
      const space = await activeSpace(scope);
      const row = await db()
        .prepare('SELECT id, user_id, space_id, kind, entity_id, label, deleted_at FROM trash_items WHERE id = ? AND user_id = ? AND space_id = ?')
        .bind(id, space.userId, space.id)
        .first<TrashRow>();
      if (!row) throw httpError(404, 'Trash item not found');
      await db().prepare('DELETE FROM trash_items WHERE id = ? AND user_id = ? AND space_id = ?').bind(id, space.userId, space.id).run();
      return {
        id: row.id,
        userId: row.user_id,
        spaceId: row.space_id,
        kind: row.kind,
        entityId: row.entity_id,
        label: row.label,
        deletedAt: new Date(row.deleted_at),
      };
    },

    async emptyTrash(scope) {
      const space = await activeSpace(scope);
      const res = await db().prepare('DELETE FROM trash_items WHERE user_id = ? AND space_id = ?').bind(space.userId, space.id).run();
      return Number(res.meta.changes ?? 0);
    },

    async purgeTrashBefore(cutoff) {
      const res = await db().prepare('DELETE FROM trash_items WHERE deleted_at < ?').bind(cutoff.toISOString()).run();
      return Number(res.meta.changes ?? 0);
    },

    async listFolderShares(scope, folderId) {
      const space = await activeSpace(scope);
      const sql = folderId !== undefined
        ? 'SELECT * FROM folder_shares WHERE user_id = ? AND space_id = ? AND folder_id = ? ORDER BY created_at DESC, id DESC'
        : 'SELECT * FROM folder_shares WHERE user_id = ? AND space_id = ? ORDER BY created_at DESC, id DESC';
      const binds = folderId !== undefined ? [space.userId, space.id, folderId] : [space.userId, space.id];
      const rows = await db().prepare(sql).bind(...binds).all<FolderShareRow>();
      return (rows.results ?? []).map(mapShare);
    },

    async createFolderShare(input) {
      const space = await activeSpace(input.spaceId === undefined ? input.userId : { userId: input.userId, spaceId: input.spaceId });
      const folder = await repo.getFolder(spaceContext(space), input.folderId);
      if (!folder) throw httpError(404, 'Folder not found');
      const now = new Date().toISOString();
      const res = await db()
        .prepare(
          `INSERT INTO folder_shares (user_id, space_id, folder_id, token_hash, token_encrypted, expires_at, view_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .bind(space.userId, space.id, input.folderId, input.tokenHash, input.tokenEncrypted, toIso(input.expiresAt), now)
        .run();
      const row = await db().prepare('SELECT * FROM folder_shares WHERE id = ?').bind(Number(res.meta.last_row_id)).first<FolderShareRow>();
      return mapShare(row!);
    },

    async findFolderShareByHash(tokenHash) {
      const row = await db()
        .prepare(
          `SELECT fs.* FROM folder_shares fs
             JOIN spaces s ON s.id = fs.space_id AND s.user_id = fs.user_id
             JOIN users u ON u.id = fs.user_id
             JOIN folders f ON f.id = fs.folder_id AND f.user_id = fs.user_id AND f.space_id = fs.space_id
            WHERE fs.token_hash = ? AND s.archived_at IS NULL AND u.status != 'disabled'
            LIMIT 1`,
        )
        .bind(tokenHash)
        .first<FolderShareRow>();
      return row ? mapShare(row) : null;
    },

    async recordFolderShareView(id) {
      await db()
        .prepare('UPDATE folder_shares SET view_count = view_count + 1, last_viewed_at = ? WHERE id = ?')
        .bind(new Date().toISOString(), id)
        .run();
    },

    async deleteFolderShare(scope, id) {
      const space = await activeSpace(scope);
      const res = await db().prepare('DELETE FROM folder_shares WHERE id = ? AND user_id = ? AND space_id = ?').bind(id, space.userId, space.id).run();
      return Number(res.meta.changes ?? 0) > 0;
    },

    async listTokens(userId) {
      const rows = await db().prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY id DESC').bind(userId).all<ApiTokenRow>();
      return (rows.results ?? []).map(mapToken);
    },

    async createToken(scope, name, expiresAt, scopes = [], allSpaces = false): Promise<CreatedApiTokenRecord> {
      const space = await activeSpace(scope);
      const token = generateApiToken();
      const now = new Date().toISOString();
      const res = await db()
        .prepare(
          `INSERT INTO api_tokens (user_id, space_id, all_spaces, token_hash, token_prefix, name, scopes_json, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(space.userId, space.id, allSpaces ? 1 : 0, hashApiToken(token), token.slice(0, 10), name, JSON.stringify(scopes), toIso(expiresAt), now)
        .run();
      const row = await db().prepare('SELECT * FROM api_tokens WHERE id = ?').bind(Number(res.meta.last_row_id)).first<ApiTokenRow>();
      return { ...mapToken(row!), token };
    },

    async findToken(token) {
      const tokenHash = hashApiToken(token);
      const nowIso = new Date().toISOString();
      const row = await db()
        .prepare(
          `SELECT t.* FROM api_tokens t
            WHERE t.token_hash = ? AND (t.expires_at IS NULL OR t.expires_at > ?)
            LIMIT 1`,
        )
        .bind(tokenHash, nowIso)
        .first<ApiTokenRow>();
      if (!row) return null;
      if (!row.all_spaces) {
        const sp = await db()
          .prepare('SELECT id FROM spaces WHERE id = ? AND user_id = ? AND archived_at IS NULL')
          .bind(row.space_id, row.user_id)
          .first();
        if (!sp) return null;
      }
      const user = await repo.findUserById(row.user_id);
      return user && user.status !== 'disabled' ? { ...mapToken(row), user } : null;
    },

    async touchToken(id) {
      await db().prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').bind(new Date().toISOString(), id).run();
    },

    async updateTokenAccess(userId, id, input) {
      const row = await db().prepare('SELECT * FROM api_tokens WHERE id = ? AND user_id = ?').bind(id, userId).first<ApiTokenRow>();
      if (!row) return null;
      const nextScopes = input.scopes ?? parseJson<string[]>(row.scopes_json, []);
      const nextAllSpaces = input.allSpaces ? 1 : row.all_spaces;
      await db()
        .prepare('UPDATE api_tokens SET scopes_json = ?, all_spaces = ? WHERE id = ? AND user_id = ?')
        .bind(JSON.stringify(nextScopes), nextAllSpaces, id, userId)
        .run();
      const updated = await db().prepare('SELECT * FROM api_tokens WHERE id = ?').bind(id).first<ApiTokenRow>();
      return updated ? mapToken(updated) : null;
    },

    async deleteToken(userId, id) {
      await db().prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').bind(id, userId).run();
    },

    async createSession(userId, input): Promise<CreatedAuthSessionRecord> {
      const config = await repo.getConfig();
      if (input.method) assertLoginMethod(config, input.method);
      const user = await repo.findUserById(userId);
      if (!user || user.status === 'disabled') throw httpError(401, 'Authentication required');
      const token = generateSessionToken();
      const id = randomUUID();
      const now = new Date();
      await db()
        .prepare(
          `INSERT INTO auth_sessions (id, user_id, token_hash, user_agent, ip_address, last_seen_at, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, userId, hashSessionToken(token), input.userAgent ?? null, input.ipAddress ?? null, now.toISOString(), input.expiresAt.toISOString(), now.toISOString())
        .run();
      return {
        id,
        userId,
        tokenHash: hashSessionToken(token),
        userAgent: input.userAgent ?? null,
        ipAddress: input.ipAddress ?? null,
        lastSeenAt: now,
        expiresAt: input.expiresAt,
        createdAt: now,
        token,
      };
    },

    async findSession(token) {
      const tokenHash = hashSessionToken(token);
      const row = await db()
        .prepare('SELECT * FROM auth_sessions WHERE token_hash = ? AND expires_at > ? LIMIT 1')
        .bind(tokenHash, new Date().toISOString())
        .first<AuthSessionRow>();
      if (!row) return null;
      const user = await repo.findUserById(row.user_id);
      return user && user.status !== 'disabled' ? { ...mapSession(row), user } : null;
    },

    async listSessions(userId) {
      const rows = await db()
        .prepare('SELECT * FROM auth_sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC')
        .bind(userId, new Date().toISOString())
        .all<AuthSessionRow>();
      return (rows.results ?? []).map(mapSession);
    },

    async touchSession(id) {
      await db().prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?').bind(new Date().toISOString(), id).run();
    },

    async deleteSession(userId, id) {
      await db().prepare('DELETE FROM auth_sessions WHERE id = ? AND user_id = ?').bind(id, userId).run();
    },

    async deleteOtherSessions(userId, currentId) {
      if (currentId) {
        await db().prepare('DELETE FROM auth_sessions WHERE user_id = ? AND id != ?').bind(userId, currentId).run();
      } else {
        await db().prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId).run();
      }
    },

    async listPasskeys(userId) {
      const rows = await db().prepare('SELECT * FROM passkey_credentials WHERE user_id = ? ORDER BY created_at DESC').bind(userId).all<PasskeyRow>();
      return (rows.results ?? []).map(mapPasskey);
    },

    async findPasskey(id) {
      const row = await db().prepare('SELECT * FROM passkey_credentials WHERE id = ? LIMIT 1').bind(id).first<PasskeyRow>();
      if (!row) return null;
      const user = await repo.findUserById(row.user_id);
      return user && user.status !== 'disabled' ? { ...mapPasskey(row), user } : null;
    },

    async createPasskey(input) {
      const now = new Date().toISOString();
      try {
        await db()
          .prepare(
            `INSERT INTO passkey_credentials (id, user_id, name, public_key_b64, counter, transports_json, device_type, backed_up, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            input.id,
            input.userId,
            input.name,
            Buffer.from(input.publicKey).toString('base64'),
            Number(input.counter),
            JSON.stringify(input.transports ?? []),
            input.deviceType,
            input.backedUp ? 1 : 0,
            now,
          )
          .run();
      } catch {
        throw httpError(409, 'Passkey already registered');
      }
      const row = await db().prepare('SELECT * FROM passkey_credentials WHERE id = ?').bind(input.id).first<PasskeyRow>();
      return mapPasskey(row!);
    },

    async updatePasskeyCounter(userId, id, counter) {
      await db()
        .prepare('UPDATE passkey_credentials SET counter = ?, last_used_at = ? WHERE id = ? AND user_id = ?')
        .bind(Number(counter), new Date().toISOString(), id, userId)
        .run();
    },

    async deletePasskey(userId, id) {
      const user = await repo.findUserById(userId);
      if (user?.isOwner) {
        const config = await repo.getConfig();
        const remaining = await db()
          .prepare('SELECT COUNT(*) AS c FROM passkey_credentials WHERE user_id = ? AND id != ? AND last_used_at IS NOT NULL')
          .bind(userId, id)
          .first<{ c: number }>();
        assertOwnerLogin(effectiveLoginMethods(config), ownerLoginAvailability(user, Number(remaining?.c ?? 0)));
      }
      await db().prepare('DELETE FROM passkey_credentials WHERE id = ? AND user_id = ?').bind(id, userId).run();
    },

    async createWebAuthnChallenge(input) {
      const id = randomUUID();
      const now = new Date();
      await db()
        .prepare('INSERT INTO webauthn_challenges (id, user_id, challenge, type, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, input.userId ?? null, input.challenge, input.type, input.expiresAt.toISOString(), now.toISOString())
        .run();
      return { id, userId: input.userId ?? null, challenge: input.challenge, type: input.type, expiresAt: input.expiresAt, createdAt: now };
    },

    async consumeWebAuthnChallenge(id, type, userId) {
      const nowIso = new Date().toISOString();
      const sql = userId === null
        ? 'SELECT * FROM webauthn_challenges WHERE id = ? AND type = ? AND user_id IS NULL AND expires_at > ?'
        : 'SELECT * FROM webauthn_challenges WHERE id = ? AND type = ? AND user_id = ? AND expires_at > ?';
      const binds = userId === null ? [id, type, nowIso] : [id, type, userId, nowIso];
      const row = await db().prepare(sql).bind(...binds).first<ChallengeRow>();
      if (!row) return null;
      const del = await db().prepare('DELETE FROM webauthn_challenges WHERE id = ?').bind(id).run();
      if (!del.meta.changes) return null;
      return {
        id: row.id,
        userId: row.user_id,
        challenge: row.challenge,
        type: row.type,
        expiresAt: new Date(row.expires_at),
        createdAt: new Date(row.created_at),
      };
    },

    async findMobileBookmarkRequest(scope, requestId): Promise<MobileBookmarkRequestRecord | null> {
      const space = await activeSpace(scope);
      const row = await db()
        .prepare('SELECT * FROM mobile_bookmark_requests WHERE user_id = ? AND space_id = ? AND request_id = ? LIMIT 1')
        .bind(space.userId, space.id, requestId)
        .first<MobileBookmarkRequestRow>();
      if (!row) return null;
      return {
        id: row.id,
        userId: row.user_id,
        spaceId: row.space_id,
        requestId: row.request_id,
        contentHash: row.content_hash,
        linkId: row.link_id,
        outcome: row.outcome,
        createdAt: new Date(row.created_at),
      };
    },

    async saveMobileBookmark(scope, input: MobileBookmarkSaveInput): Promise<MobileBookmarkSaveResult> {
      const space = await activeSpace(scope);
      const now = new Date().toISOString();
      const claim = await db()
        .prepare(
          `INSERT OR IGNORE INTO mobile_bookmark_requests (user_id, space_id, request_id, content_hash, link_id, outcome, created_at)
           VALUES (?, ?, ?, ?, NULL, 'created', ?)`,
        )
        .bind(space.userId, space.id, input.requestId, input.contentHash, now)
        .run();
      if (!claim.meta.changes) return { status: 'claimed' };
      try {
        const { link, existing } = await saveInSpace(space, { folderId: input.folderId, link: input.link });
        const outcome: MobileBookmarkOutcome = existing ? 'existing' : 'created';
        await db()
          .prepare('UPDATE mobile_bookmark_requests SET link_id = ?, outcome = ? WHERE space_id = ? AND request_id = ?')
          .bind(link.id, outcome, space.id, input.requestId)
          .run();
        return { status: 'saved', outcome, link };
      } catch (err) {
        await db()
          .prepare('DELETE FROM mobile_bookmark_requests WHERE space_id = ? AND request_id = ?')
          .bind(space.id, input.requestId)
          .run();
        throw err;
      }
    },
  };

  return repo;
}
