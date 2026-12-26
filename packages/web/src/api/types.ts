export type PlatformPermission = 'users:read' | 'users:manage' | 'audit:read';
export type BusinessPermission = 'bookmarks:read' | 'bookmarks:write' | 'mcp:access';
export type Membership = 'standard' | 'vip';
export type AccountStatus = 'active' | 'disabled';
export type QuotaKey = 'spaces' | 'bookmarks' | 'folders' | 'batch';
export type QuotaOverrides = Partial<Record<QuotaKey, number | null>>;
export type BusinessRules = Partial<Record<BusinessPermission, 'allow' | 'deny'>>;
export type GroupMembership = { groupId: string; expiresAt?: string | null };
export type AttributeType = 'text' | 'number' | 'date' | 'boolean' | 'enum';
export type AttributeValue = string | number | boolean;

export interface AttributeDefinition {
  key: string;
  label: string;
  type: AttributeType;
  options?: string[];
}

export interface AccessPlan {
  businessRules: BusinessRules;
  quotaOverrides: QuotaOverrides;
}

export interface UserGroup extends AccessPlan {
  id: string;
  name: string;
}

export interface AccessPolicyPayload {
  platformPermissions: PlatformPermission[];
  businessPermissions: BusinessPermission[];
  hardLimits: Record<QuotaKey, number>;
  groups: UserGroup[];
  attributes: AttributeDefinition[];
  plans: Record<Membership, AccessPlan>;
  disabledBusinessPermissions: BusinessPermission[];
}

export interface User {
  id: number;
  username: string;
  email: string;
  displayName: string;
  role: 'admin' | 'user';
  isOwner?: boolean;
  status?: AccountStatus;
  membership?: Membership;
  vipExpiresAt?: string | null;
  platformPermissions?: PlatformPermission[];
  llmProvider?: string | null;
  llmModel?: string | null;
  llmBaseUrl?: string | null;
  llmReasoningEffort?: 'none' | 'low' | 'medium' | 'high' | null;
  hasLlmApiKey?: boolean;
}

export interface ManagedUser extends User {
  assignedMembership: Membership;
  assignedPlatformPermissions: PlatformPermission[];
  emailVerifiedAt: string | null;
  groupMemberships: GroupMembership[];
  attributes: Record<string, AttributeValue>;
  businessRules: BusinessRules;
  quotaOverrides: QuotaOverrides;
  createdAt?: string;
  updatedAt?: string;
}

export interface ComputedAccess {
  membership: Membership;
  vipExpiresAt: string | null;
  platformPermissions: PlatformPermission[];
  permissions: Record<BusinessPermission, { allowed: boolean; source: string; expiresAt: string | null }>;
  quotas: Record<QuotaKey, { limit: number; configured: number | null; source: string; expiresAt: string | null }>;
}

export type SpaceVisibility = 'private' | 'public' | 'legacy';

export interface Space {
  shortPath?: string;
  id: number;
  name: string;
  slug: string;
  visibility: SpaceVisibility;
  listed: boolean;
  isDefault: boolean;
  isHome: boolean;
  archived: boolean;
  archivedAt?: string | null;
  linkHealthCheckEnabled?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface SpaceListPayload {
  items: Space[];
  defaultSpaceId: number | null;
}

export interface PublicSpaceSummary {
  path?: string;
  isDefault?: boolean;
  id: number;
  name: string;
  slug: string;
  visibility: SpaceVisibility;
}

export interface PublicSpaceOption extends PublicSpaceSummary {
  path: string;
}

export interface LoginPolicyPayload {
  loginMethods: Array<'password' | 'passkey'>;
  ownerPasswordAvailable: boolean;
  ownerPasskeyAvailable: boolean;
}

export interface RegistrationOptions {
  inviteOnly: boolean;
  verifyEmail: boolean;
  turnstileSiteKey?: string;
}

export interface RegistrationPolicySummary {
  inviteOnly: boolean;
  verifyEmail: boolean;
  turnstile: boolean;
  smtpConfigured: boolean;
  relayConfigured: boolean;
  relayFrom?: string;
  widgetConfigured: boolean;
  widgetSiteKey?: string;
}

export interface RegistrationInvite {
  id: number;
  email: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  code?: string;
}

export interface AdminConfig {
  registrationPolicy?: RegistrationPolicySummary;
  id?: number;
  allowRegistration: boolean;
  settings?: { theme?: 'light' | 'dark' | 'auto' };
}

export interface Site {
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
  updatedAt?: string;
  splashEnabled?: boolean;
  guestAccessEnabled?: boolean;
  guestAccessPasswordSet?: boolean;
  settings?: Record<string, unknown>;
}

export interface PortalSettings {
  enabled: boolean;
  url: string;
  label: string;
  imageUrl: string;
  openInNewTab: boolean;
}

export interface NavigationEntry {
  id: string;
  label: string;
  url: string;
  icon: string;
  enabled: boolean;
  openInNewTab: boolean;
}

export type FolderVisibility = 'inherited' | 'private' | 'public';

export interface Folder {
  id: number;
  userId: number;
  parentId?: number | null;
  visibility?: FolderVisibility;
  isInbox?: boolean;
  name: string;
  icon?: string | null;
  description?: string | null;
  sortOrder: number;
  passwordHint?: string | null;
  locked?: boolean;
  links?: Link[];
}

export interface Link {
  id: number;
  folderId: number;
  name: string;
  url: string;
  icon?: string | null;
  description?: string | null;
  sortOrder: number;
  healthStatus?: 'ok' | 'redirected' | 'restricted' | 'broken' | 'timeout' | 'invalid' | null;
  healthStatusCode?: number | null;
  healthReason?: string | null;
  healthFinalUrl?: string | null;
  healthCheckedAt?: string | null;
  healthCheckEnabled?: boolean;
  healthCheckUnavailable?: boolean;
  clickCount?: number;
  lastClickedAt?: string | null;
  tags?: string[];
  /** Set on a create response when the URL was already bookmarked and nothing was saved. */
  existing?: boolean;
}

export interface NavigationPayload {
  site: Site & { user?: User };
  space?: PublicSpaceSummary;
  spaces?: PublicSpaceOption[];
  folders: Folder[];
  access: {
    required: boolean;
    unlocked: boolean;
  };
}

export interface SessionPayload {
  authenticated: boolean;
  setupRequired: boolean;
  allowRegistration?: boolean;
  registrationOpen?: boolean;
  registration?: RegistrationOptions;
  loginMethods?: string[];
  user: User | null;
}

export interface BookmarkImportPreview {
  summary: {
    parsedFolders: number;
    parsedLinks: number;
    newFolders: number;
    newLinks: number;
    duplicateLinks: number;
    invalidLinks: number;
    ignoredFolders: number;
    ignoredLinks: number;
  };
  folders: Array<{ tempId: string; parentTempId: string | null; name: string; status: 'new' }>;
  links: Array<{ tempId: string; name: string; url: string; folderTempId: string | null; status: 'new' | 'duplicate' | 'invalid'; reason?: string }>;
}

export interface DuplicateLinkGroup {
  url: string;
  links: Link[];
}

export interface BulkLinkResult {
  moved?: number;
  deleted?: number;
}

export interface LinkHealthResult {
  id: number;
  name: string;
  url: string;
  status: 'ok' | 'redirected' | 'restricted' | 'broken' | 'timeout' | 'invalid';
  statusCode?: number;
  finalUrl?: string;
  reason?: string;
  checkedAt: string;
}

export interface LinkHealthSummary {
  total: number;
  ok: number;
  redirected: number;
  restricted: number;
  broken: number;
  timeout: number;
  invalid: number;
}

export type TrashItemKind = 'bookmark' | 'folder' | 'notab';

export interface TrashItem {
  id: string;
  kind: TrashItemKind;
  entityId: number;
  label: string;
  deletedAt: string;
}

export interface TrashPage {
  items: TrashItem[];
  nextCursor: string | null;
  total: number;
}

export interface FolderShare {
  id: number;
  folderId: number;
  /** Site-relative link, e.g. /s/abc… */
  path: string;
  expiresAt: string | null;
  expired: boolean;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
}

export interface SharedFolderPayload {
  folder: { id: number; parentId: number | null; name: string; icon: string | null; description: string | null };
  folders: SharedFolderPayload['folder'][];
  links: Array<{ id: number; folderId: number; name: string; url: string; icon: string | null; description: string | null }>;
  expiresAt: string | null;
}

export interface BookmarkExportSnapshot {
  settings: { enabled: boolean; cadence: 'daily' | 'weekly'; hour: number; weekday: number; keep: number };
  status: {
    webDavConfigured: boolean;
    lastRunAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    lastFile: string | null;
    files: string[];
  };
}

export interface ApiToken {
  allSpaces?: boolean;
  id: number;
  name: string;
  spaceId?: number;
  token: string;
  scopes: string[];
  expiresAt?: string | null;
  lastUsedAt?: string | null;
  createdAt: string;
}

export interface ApiTokenSummary {
  total: number;
  active: number;
  expired: number;
  neverExpires: number;
  expiringSoon: number;
}

export type AdminNotificationSource = 'nodesk' | 'links' | 'backup';
export type AdminNotificationSeverity = 'info' | 'warning' | 'critical';

export interface AdminNotification {
  key: string;
  source: AdminNotificationSource;
  severity: AdminNotificationSeverity;
  title: string;
  description: string;
  href: string;
  occurredAt: string;
  dueAt: string | null;
  entityId?: number | null;
  spaceId?: number | null;
  entityType?: 'phone' | 'domain' | 'vps' | 'subscription' | null;
  targetUrl?: string | null;
  /** Bare entity name from the server, so the client never parses it out of a localized title. */
  entityLabel?: string | null;
  renewalDate?: string | null;
  kind?: 'renewal' | 'certificate' | 'keepalive';
  read: boolean;
}

export interface AdminNotificationFeed {
  items: AdminNotification[];
  unreadCount: number;
  urgentUnreadCount?: number;
  generatedAt: string;
}

export type AuditResult = 'success' | 'failure';

export interface AuditLogEntry {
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
  createdAt: string;
}

export interface AuditLogPage {
  items: AuditLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AuditSettings {
  id: number;
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
  removed?: number;
}
