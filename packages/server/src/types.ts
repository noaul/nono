export type { SpaceContext } from './services/space.service.js';
import type { Membership, PlatformPermission } from './services/access-policy.service.js';
import type { FastifyRequest } from 'fastify';
import type { BookmarkExportService } from './services/bookmark-export.service.js';
import type { PrismaClient } from './generated/prisma/client.js';
import type { Repository } from './services/repository.js';
import type { WebAuthnService } from './services/webauthn.service.js';
import type { BackupService } from './services/backup.service.js';
import type { NotificationService } from './services/notification.service.js';
import type { NotificationDispatcher } from './services/notification-dispatch.service.js';
import type { BackupAutomationService } from './services/backup-automation.service.js';
import type { AuditLogService } from './services/audit.service.js';
import type { BackupCenterService } from './services/backup-center.service.js';
import type { BackupJobService, BackupOperationGate } from './services/backup-jobs.service.js';
import type { MobilePushOutbox } from './services/mobile-push-outbox.service.js';
import type { MobileStore } from './services/mobile-store.js';
import type { MobileDeviceService } from './services/mobile-devices.service.js';
import type { NodeskContentStore } from './services/nodesk-content.service.js';
import type { SpaceContext, SpaceRecord } from './services/space.service.js';
import type { fetchPublicResource, requestSafeResource, resolvePublicAddress } from './utils/safe-fetch.js';

export type NodeskContentStoreLike = Pick<NodeskContentStore, 'publicPath' | 'readPublicJson' | 'read' | 'list' | 'batch'>;

export type Role = 'admin' | 'user';
export type LlmProvider = 'openai' | 'claude';
export type LlmReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  displayName: string;
  role: Role;
  isOwner?: boolean;
  status?: 'active' | 'disabled';
  membership?: Membership;
  vipExpiresAt?: Date | null;
  platformPermissions?: PlatformPermission[];
}

export interface DeploymentOptions {
  /** Unspecified deployments retain the VPS defaults. */
  deploymentTarget?: 'vps' | 'cloudflare';
}

export interface AppServices extends DeploymentOptions {
  registrationMail?: (to: string, code: string) => Promise<void>;
  turnstileFetch?: typeof fetch;
  prisma: PrismaClient;
  repo: Repository;
  sessionSecret: string;
  bootstrapToken: string;
  encryptionKey: string;
  nodeskContentDir: string;
  nodeskStore?: NodeskContentStoreLike;
  runInSpaceLock?: <T>(context: SpaceContext, work: (repo: Repository, space: SpaceRecord) => Promise<T>) => Promise<T>;
  llmClient?: LlmClient;
  publicFetcher?: typeof fetchPublicResource;
  publicAddressResolver?: typeof resolvePublicAddress;
  safeRequester: typeof requestSafeResource;
  privateOutboundHosts: string[];
  webAuthn: WebAuthnService;
  webAuthnRpName: string;
  webAuthnRpId: string | null;
  webAuthnOrigin: string | null;
  backupService: BackupService;
  backupAutomationService: BackupAutomationService;
  backupCenterService: BackupCenterService;
  bookmarkExportService: BookmarkExportService;
  backupJobService: BackupJobService;
  backupOperationGate: BackupOperationGate;
  auditLogService: AuditLogService;
  notificationService: NotificationService;
  notificationDispatcher: NotificationDispatcher;
  mobileStore: MobileStore;
  mobileDevices: MobileDeviceService;
  mobilePushOutbox: MobilePushOutbox;
  readinessCheck: () => Promise<ReadinessChecks>;
}

export type ReadinessChecks = {
  postgres: boolean;
  nodesk: boolean;
};

export interface LlmClient {
  complete(input: { provider: LlmProvider; apiKey: string; model: string; baseUrl?: string | null; prompt: string; reasoningEffort?: LlmReasoningEffort | null; allowPrivateHosts?: string[] }): Promise<string>;
}

export interface AuthedRequest extends FastifyRequest {
  user: AuthUser;
}
