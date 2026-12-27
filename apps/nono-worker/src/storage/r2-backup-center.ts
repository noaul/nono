import { createHash, randomUUID } from 'node:crypto';
import type { BackupModule, BackupModuleAdapter, BackupBatchManifest, BackupCenterService } from '../../../../packages/server/src/services/backup-center.service.js';
import {
  BACKUP_REQUEST_FUTURE_SKEW_MS,
  BACKUP_REQUEST_VALIDITY_MS,
  type BackupJob,
  type BackupJobDownload,
  type BackupJobService,
} from '../../../../packages/server/src/services/backup-jobs.service.js';
import type { BackupRecord, BackupService } from '../../../../packages/server/src/services/backup.service.js';
import { createD1NonoBackupAdapter } from './d1-nono-backup.js';
import { isAllowedNodeskFile, normalizeNodeskLogicalPath, type R2NodeskContentStore } from './r2-nodesk-store.js';

function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

function requestTime(requestId: string): number {
  const match = /^(\d{1,16})_[A-Za-z0-9_-]{1,100}$/.exec(requestId);
  return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : NaN;
}

const NONO_BACKUP_TABLES = [
  'app_config',
  'backup_automation',
  'audit_config',
  'users',
  'sites',
  'spaces',
  'folders',
  'links',
  'folder_shares',
  'trash_items',
  'api_tokens',
  'passkey_credentials',
  'mcp_tokens',
  'mcp_grants',
  'registration_invites',
  'audit_logs',
  'notification_states',
  'notification_channels',
  'notification_deliveries',
  'mobile_bookmark_requests',
  'mobile_devices',
  'mobile_events',
  'mobile_push_attempts',
] as const;

interface NodeskR2Snapshot {
  kind: 'nono.nodesk-r2-snapshot';
  version: 1;
  exportedAt: string;
  files: Array<{ path: string; contentBase64: string }>;
}


function validateNodesk(body: Buffer): NodeskR2Snapshot {
  let parsed: NodeskR2Snapshot;
  try { parsed = JSON.parse(body.toString('utf8')); }
  catch { throw httpError(400, 'Invalid NoDesk backup JSON'); }
  if (parsed?.kind !== 'nono.nodesk-r2-snapshot' || parsed.version !== 1 || !Array.isArray(parsed.files)) {
    throw httpError(400, 'Unsupported NoDesk backup format');
  }
  const paths = new Set<string>();
  for (const file of parsed.files) {
    if (!file || typeof file.path !== 'string' || typeof file.contentBase64 !== 'string' ||
        Buffer.from(file.contentBase64, 'base64').toString('base64') !== file.contentBase64) {
      throw httpError(400, 'Invalid NoDesk backup entry');
    }
    const normalized = normalizeNodeskLogicalPath(file.path);
    if (!isAllowedNodeskFile(normalized) || paths.has(normalized)) {
      throw httpError(400, 'Invalid or duplicate NoDesk backup path');
    }
    paths.add(normalized);
  }
  return parsed;
}

/**
 * Cloudflare D1 + R2 module adapters for `createBackupCenterService`.
 * Exports/restores portable JSON snapshots without `pg_dump` or local filesystem access.
 */
export function createCloudflareBackupModuleAdapters(options: {
  getDb: () => D1Database;
  nodeskStore: R2NodeskContentStore;
}): Record<BackupModule, BackupModuleAdapter> {
  const nono = createD1NonoBackupAdapter(options.getDb);

  async function requireOwner(userId: number) {
    const owner = await options.getDb().prepare(
      "SELECT id FROM users WHERE id = ? AND role = 'admin' AND is_owner = 1 AND status = 'active'",
    ).bind(userId).first();
    if (!owner) throw httpError(403, 'Only the site owner can back up or restore NoDesk');
  }
  const nodesk: BackupModuleAdapter = {
    module: 'nodesk',
    extension: 'json',
    contentType: 'application/json',
    async export(userId) {
      await requireOwner(userId);
      const files = await options.nodeskStore.listAllStored();
      const snapshot: NodeskR2Snapshot = {
        kind: 'nono.nodesk-r2-snapshot',
        version: 1,
        exportedAt: new Date().toISOString(),
        files: files.map((f) => ({ path: f.path, contentBase64: f.body.toString('base64') })),
      };
      return Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
    },
    async validate(body) { validateNodesk(body); },
    async restore(userId: number, body: Buffer) {
      await requireOwner(userId);
      const snapshot = validateNodesk(body);
      if (snapshot.files.length) {
        await options.nodeskStore.batch(snapshot.files);
      }
    },
  };

  return { nono, nodesk };
}

interface BackupJobRow {
  id: string;
  user_id: number;
  request_id: string;
  kind: string;
  fingerprint: string;
  status: BackupJob['status'];
  created_at: string;
  finished_at: string | null;
  result_json: string | null;
  error: string | null;
  artifact_key: string | null;
  artifact_filename: string | null;
  artifact_content_type: string | null;
  artifact_size: number | null;
}

function rowToJob(row: BackupJobRow): BackupJob {
  return {
    id: row.id,
    requestId: row.request_id,
    kind: row.kind,
    status: row.status,
    createdAt: row.created_at,
    ...(row.finished_at ? { finishedAt: row.finished_at } : {}),
    ...(row.result_json ? { result: JSON.parse(row.result_json) } : {}),
    ...(row.error ? { error: row.error } : {}),
    downloadAvailable: Boolean(row.artifact_key && row.status === 'completed'),
  };
}

/**
 * Durable Cloudflare D1 + R2 implementation of `BackupJobService`.
 * Executes backup/restore jobs cleanly within the request lifecycle (or `ctx.waitUntil`)
 * and persists metadata in D1 + downloadable artifacts in R2.
 */
export function createR2BackupJobService(options: {
  getDb: () => D1Database;
  getBucket: () => R2Bucket;
}): BackupJobService {
  return {
    async submit(input, work) {
      const issuedAt = requestTime(input.requestId);
      const nowMs = Date.now();
      if (!Number.isFinite(issuedAt)) throw httpError(400, 'Invalid Idempotency-Key');
      if (issuedAt > nowMs + BACKUP_REQUEST_FUTURE_SKEW_MS) throw httpError(400, 'Idempotency-Key timestamp is in the future');
      if (nowMs - issuedAt > BACKUP_REQUEST_VALIDITY_MS) throw httpError(400, 'Idempotency-Key has expired');

      const db = options.getDb();
      const existing = await db
        .prepare('SELECT * FROM backup_jobs WHERE user_id = ? AND request_id = ?')
        .bind(input.userId, input.requestId)
        .first<BackupJobRow>();
      if (existing) {
        if (existing.kind !== input.kind || existing.fingerprint !== input.fingerprint) {
          throw httpError(409, 'Idempotency-Key was already used for a different request');
        }
        return rowToJob(existing);
      }

      const id = randomUUID();
      const createdAt = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO backup_jobs (id, user_id, request_id, kind, fingerprint, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'running', ?)`,
        )
        .bind(id, input.userId, input.requestId, input.kind, input.fingerprint, createdAt)
        .run();

      try {
        const result = await work();
        const finishedAt = new Date().toISOString();
        let artifactKey: string | null = null;
        let artifactFilename: string | null = null;
        let artifactContentType: string | null = null;
        let artifactSize: number | null = null;
        let resultJson: string | null = null;

        if (result && typeof result === 'object' && 'body' in result && Buffer.isBuffer((result as { body: unknown }).body)) {
          const artifact = result as { filename: string; contentType: string; body: Buffer };
          artifactKey = `backup-jobs/${id}/${artifact.filename}`;
          artifactFilename = artifact.filename;
          artifactContentType = artifact.contentType;
          artifactSize = artifact.body.length;
          await options.getBucket().put(artifactKey, artifact.body, {
            httpMetadata: { contentType: artifact.contentType },
          });
          resultJson = JSON.stringify({ filename: artifact.filename, contentType: artifact.contentType, size: artifact.body.length });
        } else if (result !== undefined) {
          resultJson = JSON.stringify(result);
        }

        await db
          .prepare(
            `UPDATE backup_jobs
                SET status = 'completed', finished_at = ?, result_json = ?,
                    artifact_key = ?, artifact_filename = ?, artifact_content_type = ?, artifact_size = ?
              WHERE id = ?`,
          )
          .bind(finishedAt, resultJson, artifactKey, artifactFilename, artifactContentType, artifactSize, id)
          .run();
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Backup job failed';
        await db
          .prepare("UPDATE backup_jobs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?")
          .bind(new Date().toISOString(), message, id)
          .run();
      }

      const done = await db.prepare('SELECT * FROM backup_jobs WHERE id = ?').bind(id).first<BackupJobRow>();
      return rowToJob(done!);
    },

    async get(id, userId) {
      const row = await options.getDb().prepare('SELECT * FROM backup_jobs WHERE id = ? AND user_id = ?').bind(id, userId).first<BackupJobRow>();
      if (!row) throw httpError(404, 'Backup job not found or expired');
      return rowToJob(row);
    },

    async list(userId) {
      const rows = await options.getDb()
        .prepare('SELECT * FROM backup_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
        .bind(userId)
        .all<BackupJobRow>();
      return (rows.results ?? []).map(rowToJob);
    },

    async download(id, userId): Promise<BackupJobDownload> {
      const row = await options.getDb().prepare('SELECT * FROM backup_jobs WHERE id = ? AND user_id = ?').bind(id, userId).first<BackupJobRow>();
      if (!row || !row.artifact_key || !row.artifact_filename) {
        throw httpError(404, 'Backup download is not available');
      }
      const obj = await options.getBucket().get(row.artifact_key);
      if (!obj) throw httpError(404, 'Backup artifact not found');
      const body = Buffer.from(await obj.arrayBuffer());
      return {
        path: row.artifact_key,
        body,
        filename: row.artifact_filename,
        contentType: row.artifact_content_type || 'application/json',
        size: body.length,
      };
    },
  };
}


const SNAPSHOT_ID = /^\d{8}T\d{6}Z(?:-[a-f0-9]{6})?$/;

function assertSnapshotId(id: string) {
  if (!SNAPSHOT_ID.test(id)) throw httpError(400, 'Invalid backup identifier');
}

function sha256(body: Buffer) {
  return createHash('sha256').update(body).digest('hex');
}

function parseRecord(id: string, raw: string): BackupRecord {
  let record: BackupRecord;
  try { record = JSON.parse(raw); }
  catch { throw httpError(409, 'Invalid backup metadata'); }
  if (record?.kind !== 'nono.full-backup' || record.version !== 4 || record.id !== id ||
      !SNAPSHOT_ID.test(id) || typeof record.createdAt !== 'string' ||
      !/^nono-local-backup-\d{8}T\d{6}Z(?:-[a-f0-9]{6})?\.json$/.test(record.filename) ||
      !Number.isSafeInteger(record.size) || record.size <= 0 || !/^[a-f0-9]{64}$/.test(record.sha256)) {
    throw httpError(409, 'Invalid backup metadata');
  }
  return record;
}

function verifyBundle(body: Buffer) {
  try {
    const bundle = JSON.parse(body.toString('utf8'));
    if (bundle.kind !== 'nono.local-backup-bundle' || bundle.version !== 1) throw new Error();
    for (const module of ['nono', 'nodesk']) {
      const artifact = bundle.modules[module];
      const bytes = Buffer.from(artifact.body, 'base64');
      if (artifact.module !== module || artifact.encoding !== 'base64' || artifact.size !== bytes.length ||
          artifact.sha256 !== sha256(bytes) || bytes.toString('base64') !== artifact.body) throw new Error();
      if (module === 'nodesk') {
        validateNodesk(bytes);
      } else {
        const snapshot = JSON.parse(bytes.toString('utf8'));
        if (snapshot.kind !== 'nono.d1-snapshot' || snapshot.version !== 1 ||
            !NONO_BACKUP_TABLES.every(table => Array.isArray(snapshot.tables[table])) ||
            !snapshot.tables.users.some((u: { is_owner: number }) => u.is_owner === 1)) throw new Error();
      }
    }
  } catch {
    throw httpError(409, 'Invalid backup bundle or module checksum mismatch');
  }
}

/**
 * Cloudflare `BackupService` for `/api/admin/backups` & scheduled Cron backups.
 * Uses WebDAV when configured; otherwise stores full snapshots directly in Cloudflare R2 (`BACKUP_BUCKET`).
 */
export function createCloudflareBackupService(options: {
  getDb: () => D1Database;
  getBucket: () => R2Bucket;
  backupCenter: BackupCenterService;
  sourceCommit?: string;
}): BackupService {
  const R2_BACKUP_PREFIX = 'snapshots/';

  async function ownerId() {
    const row = await options.getDb()
      .prepare("SELECT id FROM users WHERE role = 'admin' AND is_owner = 1 AND status = 'active' ORDER BY id ASC LIMIT 1")
      .first<{ id: number }>();
    if (!row) throw httpError(503, 'An administrator account is required for backup');
    return row.id;
  }

  // BackupService has no caller argument. Its HTTP routes must be restricted to the owner.
  // This archive is intentionally never accepted as a portable NoNo import.
  async function createArchive(uid: number, id: string, createdAt: string) {
    const local = await options.backupCenter.createLocalBackup(uid, 'nodesk');
    const db = options.getDb();
    const results = await db.batch(NONO_BACKUP_TABLES.map(table => db.prepare(`SELECT * FROM ${table}`)));
    const tables = Object.fromEntries(NONO_BACKUP_TABLES.map((name, i) => [name, results[i].results]));
    const bytes = Buffer.from(JSON.stringify({ kind: 'nono.d1-snapshot', version: 1, exportedAt: createdAt, tables }));
    const nono = {
      module: 'nono', encoding: 'base64', extension: 'json', contentType: 'application/json',
      size: bytes.length, sha256: sha256(bytes), body: bytes.toString('base64'),
    };
    return Buffer.from(JSON.stringify({
      kind: 'nono.local-backup-bundle', version: 1, id, createdAt, sourceCommit: options.sourceCommit || 'cloudflare-worker',
      modules: { nono, nodesk: JSON.parse(local.body.toString('utf8')).artifact },
    }));
  }

  async function readSnapshot(id: string) {
    assertSnapshotId(id);
    const bucket = options.getBucket();
    const path = `${R2_BACKUP_PREFIX}${id}.json`;
    const [meta, data] = await Promise.all([bucket.get(`${R2_BACKUP_PREFIX}${id}.meta.json`), bucket.get(path)]);
    if (!meta || !data) throw httpError(404, 'Backup not found');
    const record = parseRecord(id, await meta.text());
    const body = Buffer.from(await data.arrayBuffer());
    if (body.length !== record.size || sha256(body) !== record.sha256) throw httpError(409, 'Backup checksum mismatch');
    verifyBundle(body);
    return { record, path, filename: record.filename, size: body.length, contentType: 'application/json', body };
  }

  function batchToRecord(batch: BackupBatchManifest): BackupRecord {
    const modules = Object.values(batch.modules).filter(Boolean);
    return {
      kind: 'nono.full-backup',
      version: 4,
      id: batch.id,
      filename: `${batch.id}.json`,
      createdAt: batch.createdAt,
      sourceCommit: batch.sourceCommit,
      size: modules.reduce((sum, item) => sum + Number(item?.size || 0), 0),
      sha256: createHash('sha256').update(JSON.stringify(batch)).digest('hex'),
      status: 'verified',
      components: ['postgres', 'nodesk'],
      componentRecords: {},
    };
  }

  return {
    async list() {
      if (await options.backupCenter.isWebDavConfigured()) {
        return (await options.backupCenter.listWebDavBatches()).map(batchToRecord);
      }
      const bucket = options.getBucket();
      const records: BackupRecord[] = [];
      let cursor: string | undefined;
      do {
        const listed = await bucket.list({ prefix: R2_BACKUP_PREFIX, cursor });
        for (const obj of listed.objects) {
          if (!obj.key.endsWith('.meta.json')) continue;
          const meta = await bucket.get(obj.key);
          if (!meta) continue;
          const id = obj.key.slice(R2_BACKUP_PREFIX.length, -'.meta.json'.length);
          const raw = await meta.text();
          try { records.push(parseRecord(id, raw)); }
          catch { /* Skip malformed metadata without losing the rest of the history. */ }
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
      return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async create() {
      const uid = await ownerId();
      if (await options.backupCenter.isWebDavConfigured()) {
        return batchToRecord(await options.backupCenter.backupToWebDav(uid));
      }
      const createdAt = new Date().toISOString();
      const id = createdAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z') + '-' + randomUUID().slice(0, 6);
      const body = await createArchive(uid, id, createdAt);
      verifyBundle(body);
      const record: BackupRecord = {
        kind: 'nono.full-backup',
        version: 4,
        id,
        filename: `nono-local-backup-${id}.json`,
        createdAt,
        sourceCommit: options.sourceCommit || 'cloudflare-worker',
        size: body.length,
        sha256: sha256(body),
        status: 'verified',
        components: ['postgres', 'nodesk'],
        componentRecords: {},
      };
      const bucket = options.getBucket();
      const path = `${R2_BACKUP_PREFIX}${id}.json`;
      const httpMetadata = { contentType: 'application/json' };
      await bucket.put(path, body, { httpMetadata });
      try {
        await bucket.put(`${R2_BACKUP_PREFIX}${id}.meta.json`, JSON.stringify(record), { httpMetadata });
      } catch (error) {
        await bucket.delete(path).catch(() => undefined);
        throw error;
      }
      return record;
    },

    async remove(id: string) {
      assertSnapshotId(id);
      if (await options.backupCenter.isWebDavConfigured()) {
        return options.backupCenter.removeWebDavBatch(id);
      }
      const bucket = options.getBucket();
      const existing = await bucket.head(`${R2_BACKUP_PREFIX}${id}.meta.json`);
      if (!existing) return false;
      await Promise.all([
        bucket.delete(`${R2_BACKUP_PREFIX}${id}.json`),
        bucket.delete(`${R2_BACKUP_PREFIX}${id}.meta.json`),
      ]);
      return true;
    },

    async verify(id: string) {
      if (await options.backupCenter.isWebDavConfigured()) {
        throw httpError(501, 'Standalone verification of WebDAV batches is unavailable');
      }
      return (await readSnapshot(id)).record;
    },

    async drill() {
      throw httpError(501, 'Snapshot restore drills are unavailable on Cloudflare');
    },

    async restore() {
      throw httpError(501, 'Full snapshot restore is unavailable on Cloudflare');
    },

    async resolveDownload(id: string) {
      if (await options.backupCenter.isWebDavConfigured()) {
        throw httpError(501, 'WebDAV downloads are unavailable through the snapshot API');
      }
      return readSnapshot(id);
    },
  };
}
