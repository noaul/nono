import type { McpToken } from '../generated/prisma/client.js';
import { assertProof, readPolicy, type RegistrationPolicy, type RegistrationProof } from './registration-policy.js';
import { MemoryRegistrationStore, type prismaRegistrationStore } from './registration-store.js';
import { assertLoginMethod, assertOwnerLogin, effectiveLoginMethods, ownerLoginAvailability, registrationIsOpen, type LoginMethod } from './login-policy.service.js';
import { assertOwnedIds, assertQuota, assertSpacePatch, spaceChanges, spaceContext, spaceNotFound, type SpaceContext, type SpacePatch, type SpaceRecord, type SpaceScope } from './space.service.js';
export type { SpaceContext } from './space.service.js';
import { isReservedSlug } from '../utils/site-settings.js';
import { BING_BACKGROUND } from '../utils/background.js';
import { randomUUID } from 'node:crypto';
import { generateApiToken, generateSessionToken, hashApiToken, hashSessionToken } from '../utils/crypto.js';
import type { Role } from '../types.js';
import { accountIdentity, assertAdminSurvives, assertUserManagement, defaultAccessPolicy, hardLimits } from './access-policy.service.js';
import type { AccessPolicy, AttributeValue, GroupMembership, Membership, PlatformPermission, Quotas, Rules } from './access-policy.service.js';

export interface UserRecord {
  id: number;
  username: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: Role;
  isOwner?: boolean;
  status?: 'active' | 'disabled';
  membership?: Membership;
  vipExpiresAt?: Date | null;
  emailVerifiedAt?: Date | null;
  platformPermissions?: PlatformPermission[];
  groupMemberships?: GroupMembership[];
  attributes?: Record<string, AttributeValue>;
  businessRules?: Rules;
  quotaOverrides?: Quotas;
  llmProvider?: string | null;
  llmApiKey?: string | null;
  llmModel?: string | null;
  llmBaseUrl?: string | null;
  llmReasoningEffort?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SiteRecord {
  id: number;
  userId: number;
  name: string;
  description: string;
  slug: string;
  backgroundImage?: string | null;
  backgroundColor: string;
  fontColor: string;
  searchUrlTemplate: string;
  localSearchFirst: boolean;
  guestAccessEnabled: boolean;
  guestAccessPasswordHash?: string | null;
  settings: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface FolderRecord {
  id: number;
  userId: number;
  spaceId?: number;
  parentId?: number | null;
  visibility?: 'inherited' | 'private' | 'public';
  isInbox?: boolean;
  name: string;
  icon?: string | null;
  description?: string | null;
  sortOrder: number;
  passwordHash?: string | null;
  passwordHint?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LinkRecord {
  id: number;
  folderId: number;
  name: string;
  url: string;
  icon?: string | null;
  description?: string | null;
  sortOrder: number;
  healthCheckEnabled?: boolean;
  healthStatus?: LinkHealthStatus | null;
  healthStatusCode?: number | null;
  healthReason?: string | null;
  healthFinalUrl?: string | null;
  healthCheckedAt?: Date | null;
  clickCount?: number;
  lastClickedAt?: Date | null;
  tags?: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface TagSummary {
  name: string;
  count: number;
}

export const MAX_TAGS_PER_LINK = 20;
export const MAX_TAG_LENGTH = 32;

/** Trims, drops empties and case-insensitive repeats (first spelling wins), and caps the list. */
export function normalizeTags(values: readonly string[]) {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const value of values) {
    const tag = String(value).trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length === MAX_TAGS_PER_LINK) break;
  }
  return tags;
}

export interface LinkSearchOptions {
  limit: number;
  /** Restrict to these folders; omit to search every folder the user owns. */
  folderIds?: number[];
  /** Exact, case-sensitive tag the link must carry. */
  tag?: string;
  /** Stored health status or a filter for enabled issues, pending checks or ignored links. */
  health?: LinkHealthFilter;
}

export type LinkSearchHit = LinkRecord & { score: number };

export function linkSearchTerms(query: string) {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
}

export interface BookmarkImportFolder {
  /** Plan-local key; children reference their parent's key, so parents must come first. */
  key: string;
  parentKey: string | null;
  name: string;
  icon: string;
  sortOrder: number;
}

export interface BookmarkImportLink {
  healthCheckEnabled?: boolean;
  /** Either a folder created by this import (folderKey) or an existing owned folder (folderId). */
  folderKey?: string | null;
  folderId?: number | null;
  name: string;
  url: string;
  icon: string;
  description: string;
  sortOrder: number;
}

export interface BookmarkImportPlan {
  folders: BookmarkImportFolder[];
  links: BookmarkImportLink[];
}

export type TrashItemKind = 'bookmark' | 'folder' | 'notab';

export interface TrashItemRecord {
  id: string;
  userId: number;
  spaceId?: number;
  kind: TrashItemKind;
  entityId: number;
  label: string;
  payload: Record<string, unknown>;
  deletedAt: Date;
}

export type TrashItemSummary = Omit<TrashItemRecord, 'payload'>;

export interface TrashListOptions {
  limit: number;
  /** Opaque cursor from a previous page's nextCursor. */
  cursor?: string | null;
}

export interface TrashItemPage {
  items: TrashItemSummary[];
  nextCursor: string | null;
  total: number;
}

export function encodeTrashCursor(item: { deletedAt: Date; id: string }) {
  return Buffer.from(JSON.stringify([item.deletedAt.toISOString(), item.id])).toString('base64url');
}

export function decodeTrashCursor(cursor: string) {
  try {
    const [deletedAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const date = new Date(deletedAt);
    if (typeof id === 'string' && id && !Number.isNaN(date.getTime())) return { deletedAt: date, id };
  } catch {
    // Falls through to the 400 below.
  }
  throw Object.assign(new Error('Invalid trash cursor'), { statusCode: 400 });
}

export const LINK_HEALTH_STATUSES = ['ok', 'redirected', 'restricted', 'broken', 'timeout', 'invalid'] as const;
export type LinkHealthStatus = typeof LINK_HEALTH_STATUSES[number];
export type LinkHealthFilter = LinkHealthStatus | 'unchecked' | 'issues' | 'ignored';
export const LINK_ISSUE_STATUSES: readonly LinkHealthStatus[] = ['broken', 'timeout', 'invalid'];

export function hasLinkIssue(link: Pick<LinkRecord, 'healthStatus' | 'healthCheckEnabled'>) {
  return link.healthCheckEnabled !== false && link.healthStatus != null && LINK_ISSUE_STATUSES.includes(link.healthStatus);
}

export interface LinkHealthUpdate {
  id: number;
  url: string;
  status: LinkHealthStatus;
  statusCode?: number | null;
  reason?: string | null;
  finalUrl?: string | null;
  checkedAt: Date;
}

export interface ApiTokenRecord {
  allSpaces?: boolean;
  id: number;
  userId: number;
  spaceId?: number;
  tokenHash: string;
  tokenPrefix: string;
  name: string;
  scopes: string[];
  expiresAt?: Date | null;
  lastUsedAt?: Date | null;
  createdAt: Date;
}

export interface FolderShareRecord {
  id: number;
  userId: number;
  spaceId?: number;
  folderId: number;
  tokenHash: string;
  tokenEncrypted: string;
  expiresAt?: Date | null;
  viewCount: number;
  lastViewedAt?: Date | null;
  createdAt: Date;
}

export interface CreatedApiTokenRecord extends ApiTokenRecord {
  token: string;
}

export interface AuthSessionRecord {
  id: string;
  userId: number;
  tokenHash: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  lastSeenAt: Date;
  expiresAt: Date;
  createdAt: Date;
}

export interface CreatedAuthSessionRecord extends AuthSessionRecord {
  token: string;
}

export interface PasskeyCredentialRecord {
  id: string;
  userId: number;
  name: string;
  publicKey: Uint8Array;
  counter: bigint;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
  lastUsedAt?: Date | null;
  createdAt: Date;
}

export interface WebAuthnChallengeRecord {
  id: string;
  userId?: number | null;
  challenge: string;
  type: 'registration' | 'authentication';
  expiresAt: Date;
  createdAt: Date;
}

export interface AppConfigRecord {
  registrationPolicy?: RegistrationPolicy;
  id: number;
  allowRegistration: boolean;
  defaultRole: Role;
  settings: Record<string, unknown>;
  initializedAt?: Date | null;
  loginMethods?: LoginMethod[];
}

export type BackupCadence = 'daily' | 'weekly';

export interface BackupAutomationRecord {
  id: number;
  enabled: boolean;
  cadence: BackupCadence;
  hour: number;
  weekday: number;
  retentionDays: number;
  maxBackups: number;
  lastScheduledFor?: string | null;
  lastStartedAt?: Date | null;
  lastCompletedAt?: Date | null;
  lastSuccessAt?: Date | null;
  lastFailureAt?: Date | null;
  lastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type AuditResult = 'success' | 'failure';
export const privateAuditResources = ['bookmark', 'folder', 'notab', 'folder_share', 'tag', 'trash', 'space', 'site', 'llm'] as const;

export function auditDetailsVisible(record: AuditLogRecord, viewerId?: number | null) {
  return viewerId === undefined || record.actorUserId === viewerId ||
    !privateAuditResources.some((type) => type === record.resourceType);
}

export interface AuditConfigRecord {
  id: number;
  retentionDays: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLogRecord {
  id: number;
  actorUserId?: number | null;
  actorUsername: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  resourceLabel?: string | null;
  result: AuditResult;
  statusCode: number;
  ipAddress?: string | null;
  userAgent?: string | null;
  details: Record<string, unknown>;
  createdAt: Date;
}

export interface AuditLogQuery {
  viewerId?: number | null;
  page: number;
  pageSize: number;
  actor?: string;
  action?: string;
  resourceType?: string;
  result?: AuditResult;
  search?: string;
  from?: Date;
  to?: Date;
}

export interface AuditLogPage {
  items: AuditLogRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export interface BookmarkSaveInput {
  folderId?: number;
  folderName?: string;
  allowDuplicate?: boolean;
  link: Omit<LinkRecord, 'id' | 'folderId' | 'createdAt' | 'updatedAt'>;
}

export type MobileBookmarkOutcome = 'created' | 'existing';

export interface MobileBookmarkRequestRecord {
  id: number;
  userId: number;
  spaceId?: number;
  requestId: string;
  contentHash: string;
  linkId: number | null;
  outcome: MobileBookmarkOutcome;
  createdAt: Date;
}

export interface MobileBookmarkSaveInput {
  requestId: string;
  contentHash: string;
  folderId?: number;
  link: Omit<LinkRecord, 'id' | 'folderId' | 'createdAt' | 'updatedAt'>;
}

/**
 * `saved`: this call claimed the requestId and either created the bookmark or found the URL already
 * bookmarked. `claimed`: another call already holds the requestId (seen before or lost the race on the
 * unique key); the caller reads the stored request and replays it.
 */
export type MobileBookmarkSaveResult =
  | { status: 'saved'; outcome: MobileBookmarkOutcome; link: LinkRecord }
  | { status: 'claimed' };

export interface Repository {
  registration: ReturnType<typeof prismaRegistrationStore>;
  getConfig(): Promise<AppConfigRecord>;
  getAccessPolicy(): Promise<AccessPolicy>;
  updateAccessPolicy(update: (policy: AccessPolicy) => AccessPolicy): Promise<AccessPolicy>;
  updateConfig(input: Omit<Partial<AppConfigRecord>, 'loginMethods'>): Promise<AppConfigRecord>;
  updateLoginMethods(ownerId: number, methods: LoginMethod[]): Promise<void>;
  getBackupAutomation(): Promise<BackupAutomationRecord>;
  updateBackupAutomation(input: Partial<BackupAutomationRecord>): Promise<BackupAutomationRecord>;
  getAuditConfig(): Promise<AuditConfigRecord>;
  updateAuditConfig(input: Partial<AuditConfigRecord>): Promise<AuditConfigRecord>;
  createAuditLog(input: Omit<AuditLogRecord, 'id' | 'createdAt'>): Promise<AuditLogRecord>;
  listAuditLogs(query: AuditLogQuery): Promise<AuditLogPage>;
  deleteAuditLogsBefore(cutoff: Date): Promise<number>;
  listUsers(): Promise<UserRecord[]>;
  initializeAdmin(input: Omit<UserRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<UserRecord>;
  findUserById(id: number): Promise<UserRecord | null>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  createUser(input: Omit<UserRecord, 'id' | 'createdAt' | 'updatedAt'>, registration?: boolean, proof?: RegistrationProof): Promise<UserRecord>;
  updateUser(id: number, input: Partial<UserRecord>, actorId?: number): Promise<UserRecord>;
  deleteUser(id: number, actorId?: number): Promise<void>;
  revokeUserSessions(id: number, actorId: number): Promise<void>;
  getSite(userId: number): Promise<SiteRecord | null>;
  getSiteBySlug(slug: string): Promise<(SiteRecord & { user: UserRecord }) | null>;
  updateSite(userId: number, input: Partial<SiteRecord>, context?: SpaceContext): Promise<SiteRecord>;
  listSpaces(userId: number): Promise<SpaceRecord[]>;
  getSpace(scope: SpaceScope): Promise<SpaceRecord | null>;
  getInitialSpace(userId: number): Promise<SpaceRecord | null>;
  getSpaceByLegacySlug(slug: string): Promise<SpaceRecord | null>;
  findUserByAddress(address: string): Promise<UserRecord | null>;
  occupiedAddresses(slugs: string[]): Promise<Set<string>>;
  getOwnerSpaceBySlug(slug: string): Promise<SpaceRecord | null>;
  getHomeSpace(): Promise<SpaceRecord | null>;
  createSpace(userId: number, input: { name: string; slug?: string }): Promise<SpaceRecord>;
  updateSpace(context: SpaceContext, patch: SpacePatch): Promise<SpaceRecord>;
  updateSpaceAppearance(context: SpaceContext, appearance: SpaceRecord['appearance']): Promise<SpaceRecord>;
  listFolders(scope: SpaceScope): Promise<FolderRecord[]>;
  getFolder(scope: SpaceScope, id: number): Promise<FolderRecord | null>;
  createFolder(input: Omit<FolderRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<FolderRecord>;
  updateFolder(scope: SpaceScope, id: number, input: Partial<FolderRecord>): Promise<FolderRecord>;
  reorderFolders(scope: SpaceScope, ids: number[]): Promise<void>;
  deleteFolder(scope: SpaceScope, id: number): Promise<void>;
  deleteFolders(scope: SpaceScope, ids: number[]): Promise<void>;
  /** Writes a whole import or nothing. */
  importBookmarkPlan(scope: SpaceScope, plan: BookmarkImportPlan): Promise<{ folders: number; links: number }>;
  listLinks(scope: SpaceScope): Promise<LinkRecord[]>;
  getLink(scope: SpaceScope, id: number): Promise<LinkRecord | null>;
  /** Owned links among `ids`, in display order; ids the user does not own are dropped. */
  getLinksByIds(scope: SpaceScope, ids: number[]): Promise<LinkRecord[]>;
  listFolderLinks(scope: SpaceScope, folderId: number): Promise<LinkRecord[]>;
  /** Oldest owned link whose URL equals the normalized `url` exactly (see duplicateUrlKey). */
  findLinkByUrl(scope: SpaceScope, url: string): Promise<LinkRecord | null>;
  /** Every tag the user has used, most used first. */
  listTags(scope: SpaceScope): Promise<TagSummary[]>;
  /** Owned links carrying `tag` (exact spelling). */
  listLinksWithTag(scope: SpaceScope, tag: string): Promise<LinkRecord[]>;
  /** Every whitespace-separated term must appear in the name, URL or description; best matches first. */
  searchLinks(scope: SpaceScope, query: string, options: LinkSearchOptions): Promise<LinkSearchHit[]>;
  saveBookmark(scope: SpaceScope, input: BookmarkSaveInput): Promise<{ link: LinkRecord; existing: boolean }>;
  bulkMoveLinks(scope: SpaceScope, ids: number[], folderId: number, sortOrders: number[]): Promise<void>;
  createLink(input: Omit<LinkRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<LinkRecord>;
  updateLink(scope: SpaceScope, id: number, input: Partial<LinkRecord>): Promise<LinkRecord>;
  updateLinkHealth(scope: SpaceScope, updates: LinkHealthUpdate[]): Promise<void>;
  recordLinkClick(scope: SpaceScope, id: number): Promise<boolean>;
  reorderLinks(scope: SpaceScope, ids: number[]): Promise<void>;
  moveLink(scope: SpaceScope, id: number, targetFolderId: number, sourceIds: number[], targetIds: number[]): Promise<LinkRecord>;
  deleteLink(scope: SpaceScope, id: number): Promise<void>;
  deleteLinks(scope: SpaceScope, ids: number[]): Promise<void>;
  /** Newest first, ordered by (deletedAt, id) descending; payloads are not loaded. */
  listTrashItems(scope: SpaceScope, options: TrashListOptions): Promise<TrashItemPage>;
  restoreTrashItem(scope: SpaceScope, id: string): Promise<TrashItemRecord>;
  permanentlyDeleteTrashItem(scope: SpaceScope, id: string): Promise<TrashItemSummary>;
  emptyTrash(scope: SpaceScope): Promise<number>;
  /** Retention purge across every user. */
  purgeTrashBefore(cutoff: Date): Promise<number>;
  /** Newest first; `folderId` narrows to one folder. */
  listFolderShares(scope: SpaceScope, folderId?: number): Promise<FolderShareRecord[]>;
  createFolderShare(input: Omit<FolderShareRecord, 'id' | 'viewCount' | 'lastViewedAt' | 'createdAt'>): Promise<FolderShareRecord>;
  findFolderShareByHash(tokenHash: string): Promise<FolderShareRecord | null>;
  recordFolderShareView(id: number): Promise<void>;
  deleteFolderShare(scope: SpaceScope, id: number): Promise<boolean>;
  listTokens(userId: number): Promise<ApiTokenRecord[]>;
  createToken(scope: SpaceScope, name: string, expiresAt?: Date | null, scopes?: string[], allSpaces?: boolean): Promise<CreatedApiTokenRecord>;
  findToken(token: string): Promise<(ApiTokenRecord & { user: UserRecord }) | null>;
  /** Records a use of the token; callers throttle, so this always writes. */
  touchToken(id: number): Promise<void>;
  // Amends scopes in place. The stored secret is untouched, so a token with amended scopes does
  // not have to be reissued and reconfigured in the extension.
  updateTokenAccess(userId: number, id: number, input: { scopes?: string[]; allSpaces?: true }): Promise<ApiTokenRecord | null>;
  deleteToken(userId: number, id: number): Promise<void>;
  createSession(userId: number, input: { userAgent?: string | null; ipAddress?: string | null; expiresAt: Date; method?: LoginMethod }): Promise<CreatedAuthSessionRecord>;
  findSession(token: string): Promise<(AuthSessionRecord & { user: UserRecord }) | null>;
  listSessions(userId: number): Promise<AuthSessionRecord[]>;
  touchSession(id: string): Promise<void>;
  deleteSession(userId: number, id: string): Promise<void>;
  deleteOtherSessions(userId: number, currentId?: string | null): Promise<void>;
  listPasskeys(userId: number): Promise<PasskeyCredentialRecord[]>;
  findPasskey(id: string): Promise<(PasskeyCredentialRecord & { user: UserRecord }) | null>;
  createPasskey(input: Omit<PasskeyCredentialRecord, 'createdAt' | 'lastUsedAt'>): Promise<PasskeyCredentialRecord>;
  updatePasskeyCounter(userId: number, id: string, counter: bigint): Promise<void>;
  deletePasskey(userId: number, id: string): Promise<void>;
  createWebAuthnChallenge(input: Omit<WebAuthnChallengeRecord, 'id' | 'createdAt'>): Promise<WebAuthnChallengeRecord>;
  consumeWebAuthnChallenge(id: string, type: WebAuthnChallengeRecord['type'], userId: number | null): Promise<WebAuthnChallengeRecord | null>;
  findMobileBookmarkRequest(scope: SpaceScope, requestId: string): Promise<MobileBookmarkRequestRecord | null>;
  /** One transaction: claim (userId, requestId), check folder ownership, reuse a same-URL bookmark or create one. */
  saveMobileBookmark(scope: SpaceScope, input: MobileBookmarkSaveInput): Promise<MobileBookmarkSaveResult>;
}

export function publicUser(user: UserRecord) {
  return {
    ...accountIdentity(user),
    llmProvider: user.llmProvider,
    llmModel: user.llmModel,
    llmBaseUrl: user.llmBaseUrl,
    llmReasoningEffort: user.llmReasoningEffort,
    hasLlmApiKey: Boolean(user.llmApiKey),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function defaultBackupAutomation(): BackupAutomationRecord {
  const now = new Date();
  return {
    id: 1,
    enabled: false,
    cadence: 'daily',
    hour: 3,
    weekday: 0,
    retentionDays: 30,
    maxBackups: 7,
    lastScheduledFor: null,
    lastStartedAt: null,
    lastCompletedAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
}

function defaultAuditConfig(): AuditConfigRecord {
  const now = new Date();
  return { id: 1, retentionDays: 180, createdAt: now, updatedAt: now };
}

export class MemoryRepository implements Repository {
  registration = new MemoryRegistrationStore();
  users: UserRecord[] = [];
  sites: SiteRecord[] = [];
  spaces: SpaceRecord[] = [];
  folders: FolderRecord[] = [];
  links: LinkRecord[] = [];
  trashItems: TrashItemRecord[] = [];
  tokens: ApiTokenRecord[] = [];
  mcpTokens: McpToken[] = [];
  folderShares: FolderShareRecord[] = [];
  sessions: AuthSessionRecord[] = [];
  passkeys: PasskeyCredentialRecord[] = [];
  webAuthnChallenges: WebAuthnChallengeRecord[] = [];
  auditLogs: AuditLogRecord[] = [];
  mobileBookmarkRequests: MobileBookmarkRequestRecord[] = [];
  private nextSpaceId = 1;
  private nextFolderId = 1;
  private nextLinkId = 1;
  config: AppConfigRecord = { id: 1, allowRegistration: false, defaultRole: 'user', settings: {}, initializedAt: null };
  backupAutomation: BackupAutomationRecord = defaultBackupAutomation();
  auditConfig: AuditConfigRecord = defaultAuditConfig();

  constructor(seed = true) {
    if (seed) this.seed();
  }

  async getConfig() {
    return this.config;
  }

  async findMobileBookmarkRequest(scope: SpaceScope, requestId: string) {
    const context = this.activeSpace(scope);
    return this.mobileBookmarkRequests.find((item) => this.belongsToSpace(item, context) && item.requestId === requestId) || null;
  }

  async saveMobileBookmark(scope: SpaceScope, input: MobileBookmarkSaveInput): Promise<MobileBookmarkSaveResult> {
    const context = this.activeSpace(scope);
    if (this.mobileBookmarkRequests.some((item) => this.belongsToSpace(item, context) && item.requestId === input.requestId)) return { status: 'claimed' };
    const { link, existing } = this.saveInSpace(context, input);
    const outcome: MobileBookmarkOutcome = existing ? 'existing' : 'created';
    this.mobileBookmarkRequests.push({ id: nextId(this.mobileBookmarkRequests), ...spaceContext(context), requestId: input.requestId, contentHash: input.contentHash, linkId: link.id, outcome, createdAt: new Date() });
    return { status: 'saved', outcome, link };
  }

  private accessPolicy = defaultAccessPolicy();

  async getAccessPolicy() {
    return structuredClone(this.accessPolicy);
  }

  async updateAccessPolicy(update: (policy: AccessPolicy) => AccessPolicy) {
    this.accessPolicy = update(structuredClone(this.accessPolicy));
    return structuredClone(this.accessPolicy);
  }

  async updateConfig(input: Omit<Partial<AppConfigRecord>, 'loginMethods'>) {
    this.config = { ...this.config, ...input, id: 1 };
    return this.config;
  }

  async updateLoginMethods(ownerId: number, methods: LoginMethod[]) {
    const owner = this.users.find((user) => user.id === ownerId && user.isOwner && user.status !== 'disabled');
    if (!owner) throw Object.assign(new Error('Site owner required'), { statusCode: 403 });
    assertOwnerLogin(methods, ownerLoginAvailability(owner, this.passkeys.filter((key) => key.userId === ownerId && key.lastUsedAt).length));
    this.config.loginMethods = [...methods];
  }

  async getBackupAutomation() {
    return this.backupAutomation;
  }

  async updateBackupAutomation(input: Partial<BackupAutomationRecord>) {
    this.backupAutomation = { ...this.backupAutomation, ...input, id: 1, updatedAt: new Date() };
    return this.backupAutomation;
  }

  async getAuditConfig() {
    return this.auditConfig;
  }

  async updateAuditConfig(input: Partial<AuditConfigRecord>) {
    this.auditConfig = { ...this.auditConfig, ...input, id: 1, updatedAt: new Date() };
    return this.auditConfig;
  }

  async createAuditLog(input: Omit<AuditLogRecord, 'id' | 'createdAt'>) {
    const record: AuditLogRecord = { ...input, id: nextId(this.auditLogs), createdAt: new Date() };
    this.auditLogs.unshift(record);
    return record;
  }

  async listAuditLogs(query: AuditLogQuery) {
    const actor = query.actor?.toLocaleLowerCase();
    const search = query.search?.toLocaleLowerCase();
    const items = this.auditLogs
      .filter((item) => !actor || item.actorUsername.toLocaleLowerCase().includes(actor))
      .filter((item) => !query.action || item.action === query.action)
      .filter((item) => !query.resourceType || item.resourceType === query.resourceType)
      .filter((item) => !query.result || item.result === query.result)
      .filter((item) => !query.from || item.createdAt >= query.from)
      .filter((item) => !query.to || item.createdAt <= query.to)
      .filter((item) => {
        if (!search) return true;
        const values = [item.actorUsername, item.ipAddress];
        if (auditDetailsVisible(item, query.viewerId)) values.push(item.resourceLabel, item.resourceId);
        return values.some((value) => String(value || '').toLocaleLowerCase().includes(search));
      })
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id - left.id);
    const start = (query.page - 1) * query.pageSize;
    return { items: items.slice(start, start + query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize };
  }

  async deleteAuditLogsBefore(cutoff: Date) {
    const initialCount = this.auditLogs.length;
    this.auditLogs = this.auditLogs.filter((item) => item.createdAt >= cutoff);
    return initialCount - this.auditLogs.length;
  }

  async listUsers() {
    return [...this.users];
  }

  async initializeAdmin(input: Omit<UserRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    if (this.config.initializedAt) throw Object.assign(new Error('Admin is already initialized'), { statusCode: 409 });
    const existingAdmin = this.users.find((user) => user.role === 'admin' && user.passwordHash);
    if (existingAdmin) throw Object.assign(new Error('Admin is already initialized'), { statusCode: 409 });

    const existing = this.users.find((user) => user.role === 'admin' && !user.passwordHash && (user.isOwner || user.username === input.username));
    if (existing) {
      const slug = input.username.toLowerCase();
      if (this.users.some((user) => user.id !== existing.id && (user.username.toLowerCase() === slug || user.email.toLowerCase() === input.email.toLowerCase())) ||
          this.sites.some((site) => site.userId !== existing.id && site.slug.toLowerCase() === slug) ||
          this.spaces.some((space) => space.userId !== existing.id && space.legacySlug?.toLowerCase() === slug)) {
        throw Object.assign(new Error('Username or email already exists'), { statusCode: 409 });
      }
      const initial = this.spaces.find((space) => space.userId === existing.id && space.ordinal === 1);
      if (initial) Object.assign(initial, { isHome: true, visibility: 'legacy' });
      else this.addInitialSpace(existing.id, input.displayName, true);
      if (!this.sites.some((site) => site.userId === existing.id)) this.sites.push(defaultSite(existing.id, input.username));
      Object.assign(existing, input, { isOwner: true, updatedAt: new Date() });
      this.config.initializedAt = new Date();
      return existing;
    }
    this.config.initializedAt = new Date();
    try {
      return await this.createUser({ ...input, isOwner: true });
    } catch (error) {
      this.config.initializedAt = null;
      throw error;
    }
  }

  async findUserById(id: number) {
    return this.users.find((user) => user.id === id) || null;
  }

  async findUserByUsername(username: string) {
    return this.users.find((user) => user.username === username) || null;
  }

  async findUserByEmail(email: string) {
    return this.users.find((user) => user.email === email) || null;
  }

  async createUser(input: Omit<UserRecord, 'id' | 'createdAt' | 'updatedAt'>, registration = false, proof?: RegistrationProof) {
    if (registration && !registrationIsOpen(this.config)) {
      throw Object.assign(new Error('Registration is closed'), { statusCode: 403 });
    }
    const username = input.username.toLowerCase();
    if (this.users.some((user) => user.username.toLowerCase() === username || user.email.toLowerCase() === input.email.toLowerCase()) ||
        this.sites.some((site) => site.slug.toLowerCase() === username) || this.spaces.some((space) => space.legacySlug?.toLowerCase() === username) ||
        this.ownerSpace(username)) {
      throw Object.assign(new Error('Username or email already exists'), { statusCode: 409 });
    }
    if (registration) {
      assertProof(readPolicy(this.config), proof);
      if (proof) this.registration.consume(input.email, proof);
    }
    const now = new Date();
    const user: UserRecord = { ...input, ...(registration ? { role: 'user', isOwner: false, emailVerifiedAt: proof?.digest ? now : null } : {}), id: nextId(this.users), createdAt: now, updatedAt: now };
    this.users.push(user);
    this.sites.push(defaultSite(user.id, user.username));
    this.addInitialSpace(user.id, user.displayName, Boolean(user.isOwner));
    return user;
  }

  async updateUser(id: number, input: Partial<UserRecord>, actorId?: number) {
    const user = this.users.find((item) => item.id === id);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    if (actorId !== undefined) assertUserManagement(this.users.find((item) => item.id === actorId) ?? null, user, input);
    assertAdminSurvives(user, input, this.activeAdminCount());
    if (input.email && input.email.toLowerCase() !== user.email.toLowerCase()) user.emailVerifiedAt = null;
    Object.assign(user, input, { updatedAt: new Date() });
    if (input.status === 'disabled') {
      this.sessions = this.sessions.filter((session) => session.userId !== id);
      this.tokens = this.tokens.filter((token) => token.userId !== id);
      this.mcpTokens = this.mcpTokens.filter(token => token.userId !== id);
    }
    return user;
  }

  async revokeUserSessions(id: number, actorId: number) {
    const user = this.users.find((item) => item.id === id);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    assertUserManagement(this.users.find((item) => item.id === actorId) ?? null, user);
    if (user.isOwner) throw Object.assign(new Error('The site owner is protected'), { statusCode: 409 });
    this.sessions = this.sessions.filter((session) => session.userId !== id);
  }

  private activeAdminCount() {
    return this.users.filter((item) => item.role === 'admin' && item.status !== 'disabled').length;
  }

  async deleteUser(id: number, actorId?: number) {
    const user = this.users.find((item) => item.id === id);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    if (actorId !== undefined) assertUserManagement(this.users.find((item) => item.id === actorId) ?? null, user);
    assertAdminSurvives(user, null, this.activeAdminCount());
    this.auditLogs.forEach((entry) => {
      if (entry.actorUserId === id) entry.actorUserId = null;
    });
    this.users = this.users.filter((user) => user.id !== id);
    this.sites = this.sites.filter((site) => site.userId !== id);
    this.spaces = this.spaces.filter((space) => space.userId !== id);
    this.folderShares = this.folderShares.filter((share) => share.userId !== id);
    this.mobileBookmarkRequests = this.mobileBookmarkRequests.filter((request) => request.userId !== id);
    this.folders = this.folders.filter((folder) => folder.userId !== id);
    this.trashItems = this.trashItems.filter((item) => item.userId !== id);
    const folderIds = new Set(this.folders.map((folder) => folder.id));
    this.links = this.links.filter((link) => folderIds.has(link.folderId));
    this.tokens = this.tokens.filter((token) => token.userId !== id);
    this.mcpTokens = this.mcpTokens.filter(token => token.userId !== id);
    this.sessions = this.sessions.filter((session) => session.userId !== id);
    this.passkeys = this.passkeys.filter((passkey) => passkey.userId !== id);
    this.webAuthnChallenges = this.webAuthnChallenges.filter((challenge) => challenge.userId !== id);
  }

  async getSite(userId: number) {
    return this.sites.find((site) => site.userId === userId) || null;
  }

  async getSiteBySlug(slug: string) {
    const site = this.sites.find((item) => item.slug === slug);
    if (!site) return null;
    const user = await this.findUserById(site.userId);
    return user ? { ...site, user } : null;
  }

  async updateSite(userId: number, input: Partial<SiteRecord>, context?: SpaceContext) {
    if (context && (context.userId !== userId || this.activeSpace(context).ordinal !== 1)) throw spaceNotFound();
    let site = this.sites.find((item) => item.userId === userId);
    if (input.slug && input.slug !== site?.slug) {
      const slug = input.slug.toLowerCase();
      if (this.sites.some((item) => item.userId !== userId && item.slug.toLowerCase() === slug) ||
          this.users.some((item) => item.id !== userId && item.username.toLowerCase() === slug) ||
          this.spaces.some((item) => item.userId !== userId && item.legacySlug?.toLowerCase() === slug) ||
          this.ownerSpace(slug)) {
        throw Object.assign(new Error('This site address is already in use'), { statusCode: 409 });
      }
    }
    if (!site) {
      site = defaultSite(userId, input.slug || `user-${userId}`);
      this.sites.push(site);
    }
    Object.assign(site, input, { id: site.id, userId, updatedAt: new Date() });
    return site;
  }

  private addInitialSpace(userId: number, name: string, isHome: boolean) {
    const now = new Date();
    this.spaces.push({ id: this.nextSpaceId++, userId, ordinal: 1, slug: '1', name, visibility: isHome ? 'legacy' : 'private',
      listed: false, isDefault: true, isHome, appearance: {}, archivedAt: null, createdAt: now, updatedAt: now });
  }

  async listSpaces(userId: number) {
    return this.spaces.filter((space) => space.userId === userId).sort((a, b) => a.ordinal - b.ordinal);
  }

  async getSpace(scope: SpaceScope) {
    return this.findActiveSpace(scope) ?? null;
  }

  async getInitialSpace(userId: number) {
    return this.spaces.find((space) => space.userId === userId && space.ordinal === 1 && !space.archivedAt) ?? null;
  }

  async getSpaceByLegacySlug(slug: string) {
    return this.spaces.find((space) => space.legacySlug === slug) ?? null;
  }

  async findUserByAddress(address: string) {
    return this.users.find((user) => user.username.toLowerCase() === address.toLowerCase()) ?? null;
  }

  async occupiedAddresses(slugs: string[]) {
    return this.takenAddresses(slugs);
  }

  private takenAddresses(slugs: string[]) {
    const addresses = new Set([
      ...this.users.map(user => user.username.toLowerCase()),
      ...this.sites.map(site => site.slug.toLowerCase()),
      ...this.spaces.map(space => space.legacySlug?.toLowerCase()),
    ]);
    return new Set(slugs.filter(slug => addresses.has(slug)));
  }

  private ownerSpace(slug: string) {
    return this.spaces.find(space => space.slug === slug &&
      this.users.some(user => user.isOwner && user.id === space.userId));
  }

  async getOwnerSpaceBySlug(slug: string) {
    const space = this.ownerSpace(slug);
    return space && !space.archivedAt ? space : null;
  }

  async getHomeSpace() {
    return this.spaces.find((space) => space.isHome && !space.archivedAt && this.users.some((user) => user.id === space.userId && user.isOwner)) ?? null;
  }

  async createSpace(userId: number, input: { name: string; slug?: string }) {
    const user = this.users.find((item) => item.id === userId && item.status !== 'disabled');
    if (!user) throw spaceNotFound();
    const all = this.spaces.filter((space) => space.userId === userId);
    if (all.length >= hardLimits.spaces) throw Object.assign(new Error('Space storage limit reached'), { statusCode: 409, code: 'QUOTA_EXCEEDED' });
    assertQuota(user, this.accessPolicy, 'spaces', all.filter((space) => !space.archivedAt).length, 1);
    const ordinal = Math.max(0, ...all.map((space) => space.ordinal)) + 1;
    const slug = input.slug ?? String(ordinal);
    if (user.isOwner && input.slug && (isReservedSlug(slug) || this.takenAddresses([slug]).has(slug))) {
      throw Object.assign(new Error('Space address is reserved or already in use'), { statusCode: 409 });
    }
    if (all.some((space) => space.slug === slug)) throw Object.assign(new Error('Space address is already in use'), { statusCode: 409 });
    const now = new Date();
    const space: SpaceRecord = { id: this.nextSpaceId++, userId, ordinal, slug, name: input.name, visibility: 'private',
      listed: false, isDefault: false, isHome: false, appearance: {}, archivedAt: null, createdAt: now, updatedAt: now };
    this.spaces.push(space);
    return space;
  }

  async updateSpace(context: SpaceContext, patch: SpacePatch) {
    const space = this.spaces.find((item) => item.id === context.spaceId && item.userId === context.userId);
    const user = this.users.find((item) => item.id === context.userId && item.status !== 'disabled');
    if (!space || !user) throw spaceNotFound();
    assertSpacePatch(space, patch, user);
    if (space.archivedAt && patch.archived === false) {
      assertQuota(user, this.accessPolicy, 'spaces', this.spaces.filter((item) => item.userId === context.userId && !item.archivedAt).length, 1);
    }
    for (const other of this.spaces) {
      if (other === space || other.userId !== space.userId) continue;
      if (patch.makeDefault) other.isDefault = false;
      if (patch.makeHome) other.isHome = false;
    }
    return Object.assign(space, spaceChanges(space, patch), { updatedAt: new Date() });
  }

  async updateSpaceAppearance(context: SpaceContext, appearance: SpaceRecord['appearance']) {
    const space = this.activeSpace(context);
    space.appearance = { ...space.appearance, ...appearance };
    space.updatedAt = new Date();
    return space;
  }

  private findActiveSpace(scope: SpaceScope, original = false) {
    return this.spaces.find((space) => !space.archivedAt && this.users.some((user) => user.id === space.userId && user.status !== 'disabled') && (typeof scope === 'number'
      ? space.userId === scope && (original ? space.ordinal === 1 : space.isDefault)
      : space.userId === scope.userId && space.id === scope.spaceId));
  }

  private activeSpace(scope: SpaceScope) {
    const space = this.findActiveSpace(scope, true);
    if (!space) throw spaceNotFound();
    return space;
  }

  private belongsToSpace(row: { userId: number; spaceId?: number }, space: SpaceRecord) {
    return row.userId === space.userId && (row.spaceId === undefined ? space.ordinal === 1 : row.spaceId === space.id);
  }

  private checkQuota(space: SpaceRecord, key: 'folders' | 'bookmarks' | 'batch', added: number) {
    const user = this.users.find((item) => item.id === space.userId && item.status !== 'disabled');
    if (!user) throw spaceNotFound();
    const folderIds = new Set(this.folders.filter((folder) => this.belongsToSpace(folder, space)).map((folder) => folder.id));
    const used = key === 'folders' ? folderIds.size : key === 'bookmarks' ? this.links.filter((link) => folderIds.has(link.folderId)).length : 0;
    assertQuota(user, this.accessPolicy, key, used, added);
  }

  async listFolders(scope: SpaceScope) {
    const context = this.activeSpace(scope);
    return this.folders.filter((folder) => this.belongsToSpace(folder, context)).sort(sortOrder);
  }

  async getFolder(scope: SpaceScope, id: number) {
    const context = this.activeSpace(scope);
    return this.folders.find((folder) => this.belongsToSpace(folder, context) && folder.id === id) || null;
  }

  async createFolder(input: Omit<FolderRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const space = this.activeSpace(input.spaceId === undefined ? input.userId : { userId: input.userId, spaceId: input.spaceId });
    if (input.parentId && !this.folders.some((folder) => folder.id === input.parentId && this.belongsToSpace(folder, space))) {
      throw Object.assign(new Error('Parent folder not found'), { statusCode: 400 });
    }
    this.checkQuota(space, 'folders', 1);
    return this.insertFolder({ ...input, ...spaceContext(space) });
  }

  private insertFolder(input: Omit<FolderRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const now = new Date();
    const folder = { ...input, visibility: input.visibility ?? 'inherited', id: this.nextFolderId++, createdAt: now, updatedAt: now };
    this.folders.push(folder);
    return folder;
  }

  async updateFolder(scope: SpaceScope, id: number, input: Partial<FolderRecord>) {
    const space = this.activeSpace(scope);
    const folders = new Map(this.folders.filter((folder) => this.belongsToSpace(folder, space)).map((folder) => [folder.id, folder]));
    const folder = folders.get(id);
    if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    const { id: _id, userId: _owner, spaceId: _space, isInbox: _inbox, ...changes } = input;
    if (folder.isInbox) delete changes.visibility;
    const seen = new Set([id]);
    for (let parentId = changes.parentId; parentId; ) {
      const parent = folders.get(parentId);
      if (!parent || seen.has(parentId)) throw Object.assign(new Error('Invalid folder hierarchy'), { statusCode: 400 });
      seen.add(parentId);
      parentId = parent.parentId;
    }
    Object.assign(folder, changes, { updatedAt: new Date() });
    return folder;
  }

  async reorderFolders(scope: SpaceScope, ids: number[]) {
    const folders = await this.listFolders(scope);
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    if (ids.some((id) => !byId.has(id))) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    const now = new Date();
    ids.forEach((id, index) => Object.assign(byId.get(id)!, { sortOrder: (ids.length - index) * 10, updatedAt: now }));
  }

  async deleteFolder(scope: SpaceScope, id: number) {
    await this.deleteFolders(scope, [id]);
  }

  async deleteFolders(scope: SpaceScope, rootIds: number[]) {
    const context = this.activeSpace(scope);
    const all = await this.listFolders(scope);
    assertOwnedIds(rootIds, all.filter((folder) => rootIds.includes(folder.id)).map((folder) => folder.id), 'Folder');
    const roots = topLevelFolderIds(all, rootIds);
    const ids = new Set<number>();
    for (const rootId of roots) {
      const folderIds = new Set(collectFolderIds(all, rootId));
      const root = all.find((folder) => folder.id === rootId);
      if (!root) continue;
      const folders = this.folders.filter((folder) => folderIds.has(folder.id));
      const links = this.links.filter((link) => folderIds.has(link.folderId));
      this.trashItems.unshift({
        id: randomUUID(),
        ...spaceContext(context),
        kind: root.parentId ? 'folder' : 'notab',
        entityId: root.id,
        label: root.name,
        payload: { folders: cloneTrashValue(folders), links: cloneTrashValue(links) },
        deletedAt: new Date(),
      });
      folderIds.forEach((folderId) => ids.add(folderId));
    }
    this.folders = this.folders.filter((folder) => !ids.has(folder.id));
    this.folderShares = this.folderShares.filter((share) => !ids.has(share.folderId));
    this.links = this.links.filter((link) => !ids.has(link.folderId));
  }

  async importBookmarkPlan(scope: SpaceScope, plan: BookmarkImportPlan) {
    const context = this.activeSpace(scope);
    const existing = new Set(this.links.filter((link) => this.folders.some((folder) => folder.id === link.folderId && this.belongsToSpace(folder, context))).map((link) => link.url.toLowerCase()));
    const links = plan.links.filter((link) => {
      if (existing.has(link.url.toLowerCase())) return false;
      existing.add(link.url.toLowerCase());
      return true;
    });
    const scopedFolders = this.folders.filter((folder) => this.belongsToSpace(folder, context));
    const known = new Set<string>();
    for (const folder of plan.folders) {
      if (folder.parentKey && !known.has(folder.parentKey)) throw new Error('Import parent is missing');
      known.add(folder.key);
    }
    for (const link of plan.links) {
      if (link.folderKey ? !known.has(link.folderKey) : !scopedFolders.some((folder) => folder.id === link.folderId)) {
        throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
      }
    }
    this.checkQuota(context, 'folders', plan.folders.length);
    this.checkQuota(context, 'bookmarks', links.length);
    const initialFolderCount = this.folders.length;
    const initialLinkCount = this.links.length;
    try {
      const idByKey = new Map<string, number>();
      for (const item of plan.folders) {
        const folder = this.insertFolder({ ...spaceContext(context), parentId: item.parentKey ? idByKey.get(item.parentKey) : null, name: item.name, icon: item.icon, description: '', sortOrder: item.sortOrder });
        idByKey.set(item.key, folder.id);
      }
      for (const item of links) this.insertLink({ ...importLinkFields(item), folderId: resolveImportFolderId(item, idByKey) });
    } catch (error) {
      this.folders.length = initialFolderCount;
      this.links.length = initialLinkCount;
      throw error;
    }
    return { folders: plan.folders.length, links: links.length };
  }

  async listLinks(scope: SpaceScope) {
    const folderIds = new Set((await this.listFolders(scope)).map((folder) => folder.id));
    return this.links.filter((link) => folderIds.has(link.folderId)).sort(sortOrder);
  }

  async getLink(scope: SpaceScope, id: number) {
    const link = this.links.find((item) => item.id === id);
    return link && await this.getFolder(scope, link.folderId) ? link : null;
  }

  async getLinksByIds(scope: SpaceScope, ids: number[]) {
    if (!ids.length) return [];
    const wanted = new Set(ids);
    const folderIds = new Set((await this.listFolders(scope)).map((folder) => folder.id));
    return this.links.filter((link) => wanted.has(link.id) && folderIds.has(link.folderId)).sort(sortOrder);
  }

  async listFolderLinks(scope: SpaceScope, folderId: number) {
    if (!await this.getFolder(scope, folderId)) return [];
    return this.links.filter((link) => link.folderId === folderId).sort(sortOrder);
  }

  async findLinkByUrl(scope: SpaceScope, url: string) {
    return (await this.listLinks(scope)).filter((link) => link.url === url).sort((a, b) => a.id - b.id)[0] || null;
  }

  async searchLinks(scope: SpaceScope, query: string, options: LinkSearchOptions) {
    const terms = linkSearchTerms(query);
    if (!terms.length) return [];
    const phrase = query.trim().toLowerCase();
    const allowed = options.folderIds ? new Set(options.folderIds) : null;
    return (await this.listLinks(scope))
      .filter((link) => !allowed || allowed.has(link.folderId))
      .filter((link) => options.tag === undefined || (link.tags || []).includes(options.tag))
      .filter((link) => {
        if (options.health === 'issues') return hasLinkIssue(link);
        if (options.health === 'ignored') return link.healthCheckEnabled === false;
        if (options.health === 'unchecked') return link.healthCheckEnabled !== false && link.healthStatus == null;
        return !options.health || link.healthStatus === options.health;
      })
      .map((link) => ({ link, haystack: `${link.name}\n${link.url}\n${link.description || ''}`.toLowerCase() }))
      .filter(({ haystack }) => terms.every((term) => haystack.includes(term)))
      .map(({ link, haystack }) => ({
        ...link,
        score: (link.name.toLowerCase().startsWith(phrase) ? 1 : 0) + (haystack.includes(phrase) ? 0.5 : 0),
      }))
      .sort((a, b) => b.score - a.score || (b.clickCount || 0) - (a.clickCount || 0) || a.id - b.id)
      .slice(0, options.limit);
  }

  async listTags(scope: SpaceScope) {
    const counts = new Map<string, number>();
    for (const link of await this.listLinks(scope)) {
      for (const tag of link.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  async listLinksWithTag(scope: SpaceScope, tag: string) {
    return (await this.listLinks(scope)).filter((link) => link.tags?.includes(tag));
  }

  async createLink(input: Omit<LinkRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const folder = this.folders.find((item) => item.id === input.folderId);
    if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    const scope = folder.spaceId === undefined ? folder.userId : { userId: folder.userId, spaceId: folder.spaceId };
    return (await this.saveBookmark(scope, { folderId: input.folderId, link: input, allowDuplicate: true })).link;
  }

  async saveBookmark(scope: SpaceScope, input: BookmarkSaveInput) {
    return this.saveInSpace(this.activeSpace(scope), input);
  }

  private saveInSpace(context: SpaceRecord, input: BookmarkSaveInput) {
    const folders = this.folders.filter((folder) => this.belongsToSpace(folder, context));
    let folder = input.folderId ? folders.find((item) => item.id === input.folderId) : undefined;
    if (input.folderId && !folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    if (!input.allowDuplicate) {
      const folderIds = new Set(folders.map((item) => item.id));
      const existing = this.links.filter((item) => folderIds.has(item.folderId) && item.url === input.link.url).sort((a, b) => a.id - b.id)[0];
      if (existing) return { link: existing, existing: true };
    }
    this.checkQuota(context, 'bookmarks', 1);
    if (!folder) {
      folder = input.folderName ? folders.find((item) => !item.parentId && item.name === input.folderName && !item.isInbox)
        : folders.find((item) => item.isInbox);
      if (!folder) {
        this.checkQuota(context, 'folders', 1);
        folder = this.insertFolder({ ...spaceContext(context), parentId: null, name: input.folderName || '收件箱', sortOrder: 0, visibility: 'private', isInbox: !input.folderName });
      }
    }
    return { link: this.insertLink({ ...input.link, folderId: folder.id }), existing: false };
  }

  private insertLink(input: Omit<LinkRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const now = new Date();
    const link = { ...input, healthCheckEnabled: input.healthCheckEnabled ?? true, clickCount: input.clickCount ?? 0, id: this.nextLinkId++, createdAt: now, updatedAt: now };
    this.links.push(link);
    return link;
  }

  async updateLink(scope: SpaceScope, id: number, input: Partial<LinkRecord>) {
    const link = await this.requiredLink(scope, id);
    if (input.folderId !== undefined) await this.requiredFolder(scope, input.folderId);
    const { id: _id, ...changes } = input;
    Object.assign(link, changes, { updatedAt: new Date() });
    return link;
  }

  async updateLinkHealth(scope: SpaceScope, updates: LinkHealthUpdate[]) {
    const links = await this.listLinks(scope);
    const byId = new Map(links.map((link) => [link.id, link]));
    for (const update of updates) {
      // A check may finish after the bookmark was deleted, edited or ignored.
      const link = byId.get(update.id);
      if (!link || link.healthCheckEnabled === false || link.url !== update.url) continue;
      Object.assign(link, {
        healthStatus: update.status,
        healthStatusCode: update.statusCode ?? null,
        healthReason: update.reason ?? null,
        healthFinalUrl: update.finalUrl ?? null,
        healthCheckedAt: update.checkedAt,
      });
    }
  }

  async recordLinkClick(scope: SpaceScope, id: number) {
    const link = (await this.listLinks(scope)).find((item) => item.id === id);
    if (!link) return false;
    link.clickCount = (link.clickCount || 0) + 1;
    link.lastClickedAt = new Date();
    return true;
  }

  async reorderLinks(scope: SpaceScope, ids: number[]) {
    const links = await this.listLinks(scope);
    const byId = new Map(links.map((link) => [link.id, link]));
    if (ids.some((id) => !byId.has(id))) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    const now = new Date();
    ids.forEach((id, index) => Object.assign(byId.get(id)!, { sortOrder: (ids.length - index) * 10, updatedAt: now }));
  }

  async moveLink(scope: SpaceScope, id: number, targetFolderId: number, sourceIds: number[], targetIds: number[]) {
    const link = await this.requiredLink(scope, id);
    await this.requiredFolder(scope, targetFolderId);
    if (link.folderId === targetFolderId) throw Object.assign(new Error('Bookmark already belongs to target folder'), { statusCode: 400 });

    const links = await this.listLinks(scope);
    const expectedSourceIds = links.filter((item) => item.folderId === link.folderId && item.id !== id).map((item) => item.id);
    const expectedTargetIds = [...links.filter((item) => item.folderId === targetFolderId).map((item) => item.id), id];
    assertExactIds(sourceIds, expectedSourceIds);
    assertExactIds(targetIds, expectedTargetIds);

    const byId = new Map(links.map((item) => [item.id, item]));
    const now = new Date();
    Object.assign(link, { folderId: targetFolderId, updatedAt: now });
    sourceIds.forEach((linkId, index) => Object.assign(byId.get(linkId)!, { sortOrder: (sourceIds.length - index) * 10, updatedAt: now }));
    targetIds.forEach((linkId, index) => Object.assign(byId.get(linkId)!, { sortOrder: (targetIds.length - index) * 10, updatedAt: now }));
    return link;
  }

  async bulkMoveLinks(scope: SpaceScope, ids: number[], folderId: number, sortOrders: number[]) {
    const context = this.activeSpace(scope);
    if (!this.folders.some((folder) => folder.id === folderId && this.belongsToSpace(folder, context))) {
      throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    }
    const folderIds = new Set(this.folders.filter((folder) => this.belongsToSpace(folder, context)).map((folder) => folder.id));
    const byId = new Map(this.links.filter((link) => ids.includes(link.id) && folderIds.has(link.folderId)).map((link) => [link.id, link]));
    assertOwnedIds(ids, [...byId.keys()], 'Link');
    this.checkQuota(context, 'batch', ids.length);
    ids.forEach((id, index) => Object.assign(byId.get(id)!, { folderId, sortOrder: sortOrders[index], updatedAt: new Date() }));
  }

  async deleteLink(scope: SpaceScope, id: number) {
    await this.trashLinks(scope, [id], false);
  }

  async deleteLinks(scope: SpaceScope, ids: number[]) {
    await this.trashLinks(scope, ids, true);
  }

  private async trashLinks(scope: SpaceScope, ids: number[], batch: boolean) {
    const context = this.activeSpace(scope);
    const owned = await this.getLinksByIds(scope, ids);
    assertOwnedIds(ids, owned.map((link) => link.id), 'Link');
    if (batch) this.checkQuota(context, 'batch', ids.length);
    for (const link of owned) {
      this.trashItems.unshift({
        id: randomUUID(),
        ...spaceContext(context),
        kind: 'bookmark',
        entityId: link.id,
        label: link.name,
        payload: { link: cloneTrashValue(link) },
        deletedAt: new Date(),
      });
    }
    const deletedIds = new Set(owned.map((link) => link.id));
    this.links = this.links.filter((item) => !deletedIds.has(item.id));
  }

  async listTrashItems(scope: SpaceScope, options: TrashListOptions) {
    const context = this.activeSpace(scope);
    const after = options.cursor ? decodeTrashCursor(options.cursor) : null;
    const owned = this.trashItems
      .filter((item) => this.belongsToSpace(item, context))
      .sort((left, right) => right.deletedAt.getTime() - left.deletedAt.getTime() || (right.id < left.id ? -1 : right.id > left.id ? 1 : 0));
    const rows = owned
      .filter((item) => !after || item.deletedAt < after.deletedAt || (item.deletedAt.getTime() === after.deletedAt.getTime() && item.id < after.id))
      .slice(0, options.limit + 1)
      .map(({ payload: _payload, ...summary }) => summary);
    return trashPage(rows, options.limit, owned.length);
  }

  async restoreTrashItem(scope: SpaceScope, id: string) {
    const context = this.activeSpace(scope);
    const item = this.trashItems.find((entry) => this.belongsToSpace(entry, context) && entry.id === id);
    if (!item) throw Object.assign(new Error('Trash item not found'), { statusCode: 404 });
    if (item.kind === 'bookmark') {
      const link = reviveLinkRecord((item.payload as { link?: unknown }).link);
      if (!await this.getFolder(scope, link.folderId)) throw Object.assign(new Error('Restore the original folder first'), { statusCode: 409 });
      if (this.links.some((entry) => entry.id === link.id)) throw Object.assign(new Error('Bookmark already exists'), { statusCode: 409 });
      this.checkQuota(context, 'bookmarks', 1);
      this.links.push(link);
    } else {
      const folders = reviveFolderRecords((item.payload as { folders?: unknown }).folders);
      const links = reviveLinkRecords((item.payload as { links?: unknown }).links);
      const root = folders.find((folder) => folder.id === item.entityId);
      if (!root) throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
      if (root.parentId && !await this.getFolder(scope, root.parentId)) throw Object.assign(new Error('Restore the parent NoTab first'), { statusCode: 409 });
      if (folders.some((folder) => this.folders.some((entry) => entry.id === folder.id))) throw Object.assign(new Error('Folder already exists'), { statusCode: 409 });
      if (links.some((link) => this.links.some((entry) => entry.id === link.id))) throw Object.assign(new Error('Bookmark already exists'), { statusCode: 409 });
      if (folders.some((folder) => !this.belongsToSpace(folder, context)) ||
          links.some((link) => !folders.some((folder) => folder.id === link.folderId))) {
        throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
      }
      if (folders.some((folder) => folder.isInbox) && this.folders.some((folder) => folder.isInbox && this.belongsToSpace(folder, context))) {
        throw Object.assign(new Error('An inbox already exists'), { statusCode: 409 });
      }
      this.checkQuota(context, 'folders', folders.length);
      this.checkQuota(context, 'bookmarks', links.length);
      this.activeSpace(spaceContext(context));
      this.folders.push(...folders.map((folder) => ({ ...folder, ...spaceContext(context) })));
      this.links.push(...links);
    }
    this.trashItems = this.trashItems.filter((entry) => entry.id !== item.id);
    return item;
  }

  async permanentlyDeleteTrashItem(scope: SpaceScope, id: string) {
    const context = this.activeSpace(scope);
    const item = this.trashItems.find((entry) => this.belongsToSpace(entry, context) && entry.id === id);
    if (!item) throw Object.assign(new Error('Trash item not found'), { statusCode: 404 });
    this.trashItems = this.trashItems.filter((entry) => entry !== item);
    const { payload: _payload, ...summary } = item;
    return summary;
  }

  async emptyTrash(scope: SpaceScope) {
    const context = this.activeSpace(scope);
    const count = this.trashItems.filter((item) => this.belongsToSpace(item, context)).length;
    this.trashItems = this.trashItems.filter((item) => !this.belongsToSpace(item, context));
    return count;
  }

  async purgeTrashBefore(cutoff: Date) {
    const before = this.trashItems.length;
    this.trashItems = this.trashItems.filter((item) => item.deletedAt >= cutoff);
    return before - this.trashItems.length;
  }

  async listFolderShares(scope: SpaceScope, folderId?: number) {
    const context = this.activeSpace(scope);
    const folderIds = new Set((await this.listFolders(scope)).map((folder) => folder.id));
    return this.folderShares
      .filter((share) => this.belongsToSpace(share, context) && folderIds.has(share.folderId) && (folderId === undefined || share.folderId === folderId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  }

  async createFolderShare(input: Omit<FolderShareRecord, 'id' | 'viewCount' | 'lastViewedAt' | 'createdAt'>) {
    const context = this.activeSpace(input.spaceId === undefined ? input.userId : { userId: input.userId, spaceId: input.spaceId });
    await this.requiredFolder(spaceContext(context), input.folderId);
    const share: FolderShareRecord = { ...input, ...spaceContext(context), id: nextId(this.folderShares), viewCount: 0, lastViewedAt: null, createdAt: new Date() };
    this.folderShares.push(share);
    return share;
  }

  async findFolderShareByHash(tokenHash: string) {
    const share = this.folderShares.find((item) => item.tokenHash === tokenHash);
    if (!share || !this.folders.some((folder) => folder.id === share.folderId && folder.userId === share.userId)) return null;
    const space = this.spaces.find((item) => item.userId === share.userId && item.id === share.spaceId && !item.archivedAt);
    return space && this.users.some((item) => item.id === space.userId && item.status !== 'disabled') ? share : null;
  }

  async recordFolderShareView(id: number) {
    const share = this.folderShares.find((item) => item.id === id);
    if (share) Object.assign(share, { viewCount: share.viewCount + 1, lastViewedAt: new Date() });
  }

  async deleteFolderShare(scope: SpaceScope, id: number) {
    const context = this.activeSpace(scope);
    const before = this.folderShares.length;
    this.folderShares = this.folderShares.filter((share) => !(this.belongsToSpace(share, context) && share.id === id));
    return this.folderShares.length < before;
  }

  async listTokens(userId: number) {
    return this.tokens.filter((token) => token.userId === userId);
  }

  async createToken(scope: SpaceScope, name: string, expiresAt?: Date | null, scopes: string[] = [], allSpaces = false) {
    const context = this.activeSpace(scope);
    const token = generateApiToken();
    const record = {
      id: nextId(this.tokens),
      allSpaces,
      ...spaceContext(context),
      tokenHash: hashApiToken(token),
      tokenPrefix: token.slice(0, 10),
      name,
      scopes,
      expiresAt,
      createdAt: new Date(),
    };
    this.tokens.push(record);
    return { ...record, token };
  }

  async findToken(token: string) {
    const tokenHash = hashApiToken(token);
    const record = this.tokens.find((item) => item.tokenHash === tokenHash && (!item.expiresAt || item.expiresAt > new Date()));
    if (!record || (!record.allSpaces && !this.spaces.some((space) => this.belongsToSpace(record, space) && !space.archivedAt))) return null;
    const user = await this.findUserById(record.userId);
    return user && user.status !== 'disabled' ? { ...record, user } : null;
  }

  async touchToken(id: number) {
    const record = this.tokens.find((item) => item.id === id);
    if (record) record.lastUsedAt = new Date();
  }

  async updateTokenAccess(userId: number, id: number, input: { scopes?: string[]; allSpaces?: true }) {
    const record = this.tokens.find((token) => token.userId === userId && token.id === id);
    if (!record) return null;
    if (input.scopes) record.scopes = input.scopes;
    if (input.allSpaces) record.allSpaces = true;
    return record;
  }

  async deleteToken(userId: number, id: number) {
    this.tokens = this.tokens.filter((token) => !(token.userId === userId && token.id === id));
  }

  async createSession(userId: number, input: { userAgent?: string | null; ipAddress?: string | null; expiresAt: Date; method?: LoginMethod }) {
    if (input.method) assertLoginMethod(this.config, input.method);
    const user = this.users.find((item) => item.id === userId);
    if (!user || user.status === 'disabled') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
    const token = generateSessionToken();
    const now = new Date();
    const record: AuthSessionRecord = {
      id: randomUUID(),
      userId,
      tokenHash: hashSessionToken(token),
      userAgent: input.userAgent || null,
      ipAddress: input.ipAddress || null,
      lastSeenAt: now,
      expiresAt: input.expiresAt,
      createdAt: now,
    };
    this.sessions.unshift(record);
    return { ...record, token };
  }

  async findSession(token: string) {
    const tokenHash = hashSessionToken(token);
    const record = this.sessions.find((session) => session.tokenHash === tokenHash && session.expiresAt > new Date());
    if (!record) return null;
    const user = await this.findUserById(record.userId);
    return user && user.status !== 'disabled' ? { ...record, user } : null;
  }

  async listSessions(userId: number) {
    return this.sessions.filter((session) => session.userId === userId && session.expiresAt > new Date());
  }

  async touchSession(id: string) {
    const session = this.sessions.find((item) => item.id === id);
    if (session) session.lastSeenAt = new Date();
  }

  async deleteSession(userId: number, id: string) {
    this.sessions = this.sessions.filter((session) => !(session.userId === userId && session.id === id));
  }

  async deleteOtherSessions(userId: number, currentId?: string | null) {
    this.sessions = this.sessions.filter((session) => session.userId !== userId || session.id === currentId);
  }

  async listPasskeys(userId: number) {
    return this.passkeys.filter((passkey) => passkey.userId === userId);
  }

  async findPasskey(id: string) {
    const passkey = this.passkeys.find((item) => item.id === id);
    if (!passkey) return null;
    const user = await this.findUserById(passkey.userId);
    return user && user.status !== 'disabled' ? { ...passkey, user } : null;
  }

  async createPasskey(input: Omit<PasskeyCredentialRecord, 'createdAt' | 'lastUsedAt'>) {
    if (this.passkeys.some((item) => item.id === input.id)) {
      throw Object.assign(new Error('Passkey already registered'), { statusCode: 409 });
    }
    const passkey: PasskeyCredentialRecord = { ...input, lastUsedAt: null, createdAt: new Date() };
    this.passkeys.unshift(passkey);
    return passkey;
  }

  async updatePasskeyCounter(userId: number, id: string, counter: bigint) {
    const passkey = this.passkeys.find((item) => item.userId === userId && item.id === id);
    if (passkey) Object.assign(passkey, { counter, lastUsedAt: new Date() });
  }

  async deletePasskey(userId: number, id: string) {
    const owner = this.users.find((user) => user.isOwner && user.id === userId);
    if (owner) {
      const remaining = this.passkeys.filter((key) => key.userId === userId && key.id !== id && key.lastUsedAt).length;
      assertOwnerLogin(effectiveLoginMethods(this.config), ownerLoginAvailability(owner, remaining));
    }
    this.passkeys = this.passkeys.filter((passkey) => !(passkey.userId === userId && passkey.id === id));
  }

  async createWebAuthnChallenge(input: Omit<WebAuthnChallengeRecord, 'id' | 'createdAt'>) {
    const challenge: WebAuthnChallengeRecord = { ...input, id: randomUUID(), createdAt: new Date() };
    this.webAuthnChallenges.push(challenge);
    return challenge;
  }

  async consumeWebAuthnChallenge(id: string, type: WebAuthnChallengeRecord['type'], userId: number | null) {
    const index = this.webAuthnChallenges.findIndex((item) => item.id === id && item.type === type && (item.userId ?? null) === userId && item.expiresAt > new Date());
    if (index < 0) return null;
    return this.webAuthnChallenges.splice(index, 1)[0] || null;
  }

  seed() {
    const now = new Date();
    const user: UserRecord = {
      id: 1,
      username: 'admin',
      email: 'admin@nono.local',
      displayName: 'NoNo Admin',
      passwordHash: '',
      role: 'admin',
      isOwner: true,
      createdAt: now,
      updatedAt: now,
    };
    this.users = [user];
    this.sites = [defaultSite(1, 'admin')];
    this.spaces = [];
    this.nextSpaceId = 1;
    this.addInitialSpace(1, 'NoNo', true);
    this.folders = [
      { id: 1, userId: 1, spaceId: this.spaces[0].id, parentId: null, name: '常用工具', icon: 'star', description: '', sortOrder: 100, createdAt: now, updatedAt: now },
      { id: 2, userId: 1, spaceId: this.spaces[0].id, parentId: null, name: '开发资源', icon: 'code', description: '', sortOrder: 90, createdAt: now, updatedAt: now },
      { id: 3, userId: 1, spaceId: this.spaces[0].id, parentId: null, name: 'AI 工具', icon: 'sparkles', description: '', sortOrder: 80, createdAt: now, updatedAt: now },
    ];
    this.nextFolderId = nextId(this.folders);
    this.links = [
      { id: 1, folderId: 1, name: 'GitHub', url: 'https://github.com/', icon: 'github', description: '', sortOrder: 100, createdAt: now, updatedAt: now },
      { id: 2, folderId: 1, name: 'MDN', url: 'https://developer.mozilla.org/', icon: 'book', description: '', sortOrder: 90, createdAt: now, updatedAt: now },
      { id: 3, folderId: 3, name: 'ChatGPT', url: 'https://chatgpt.com/', icon: 'message', description: '', sortOrder: 100, createdAt: now, updatedAt: now },
    ];
    this.nextLinkId = nextId(this.links);
  }

  private async requiredUser(id: number) {
    const user = await this.findUserById(id);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    return user;
  }

  private async requiredFolder(scope: SpaceScope, id: number) {
    const folder = await this.getFolder(scope, id);
    if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
    return folder;
  }

  private async requiredLink(scope: SpaceScope, id: number) {
    const link = await this.getLink(scope, id);
    if (!link) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
    return link;
  }
}

/** `rows` holds up to limit + 1 entries; the extra one only signals that another page exists. */
export function trashPage(rows: TrashItemSummary[], limit: number, total: number): TrashItemPage {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit && items.length ? encodeTrashCursor(items[items.length - 1]) : null, total };
}

export function importLinkFields(item: BookmarkImportLink) {
  return {
    name: item.name, url: item.url, icon: item.icon, description: item.description, sortOrder: item.sortOrder,
    ...(item.healthCheckEnabled !== undefined ? { healthCheckEnabled: item.healthCheckEnabled } : {}),
  };
}

export function resolveImportFolderId(item: BookmarkImportLink, idByKey: Map<string, number>) {
  const folderId = item.folderKey ? idByKey.get(item.folderKey) : item.folderId;
  if (!folderId) throw Object.assign(new Error('No target folder available'), { statusCode: 400 });
  return folderId;
}

export function nextId(items: Array<{ id: number }>) {
  return Math.max(0, ...items.map((item) => item.id)) + 1;
}

export function sortOrder(left: { sortOrder: number; id: number }, right: { sortOrder: number; id: number }) {
  return right.sortOrder - left.sortOrder || left.id - right.id;
}

export function defaultSite(userId: number, slug: string): SiteRecord {
  const now = new Date();
  return {
    id: userId,
    userId,
    name: 'NoNo',
    description: '一个可自托管的网址导航主页',
    slug,
    backgroundImage: BING_BACKGROUND,
    backgroundColor: '#000000',
    fontColor: '#ffffff',
    searchUrlTemplate: 'https://www.google.com/search?q={query}',
    localSearchFirst: true,
    guestAccessEnabled: false,
    guestAccessPasswordHash: null,
    settings: {},
    createdAt: now,
    updatedAt: now,
  };
}

function collectFolderIds(folders: FolderRecord[], rootId: number) {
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
  return ids;
}

function topLevelFolderIds(folders: FolderRecord[], requestedIds: number[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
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

function cloneTrashValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function reviveFolderRecords(value: unknown): FolderRecord[] {
  if (!Array.isArray(value)) throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
  return value.map((item) => {
    const record = item as FolderRecord;
    return { ...record, createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt) };
  });
}

function reviveLinkRecords(value: unknown): LinkRecord[] {
  if (!Array.isArray(value)) throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
  return value.map(reviveLinkRecord);
}

function reviveLinkRecord(value: unknown): LinkRecord {
  if (!value || typeof value !== 'object') throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
  const record = value as LinkRecord;
  return {
    ...record,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    healthCheckedAt: record.healthCheckedAt ? new Date(record.healthCheckedAt) : null,
  };
}

function assertExactIds(actual: number[], expected: number[]) {
  if (actual.length !== expected.length || new Set(actual).size !== actual.length) {
    throw Object.assign(new Error('Bookmark order changed; reload and try again'), { statusCode: 409 });
  }
  const expectedIds = new Set(expected);
  if (actual.some((id) => !expectedIds.has(id))) {
    throw Object.assign(new Error('Bookmark order changed; reload and try again'), { statusCode: 409 });
  }
}
