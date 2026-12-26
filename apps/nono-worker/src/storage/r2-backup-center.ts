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
import { buildSearchText, tokenizeForCjkFts } from '../search.js';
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

function sortFoldersTopologically(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const remaining = new Map<number, Record<string, unknown>>(rows.map((r) => [Number(r.id), r]));
  const ordered: Array<Record<string, unknown>> = [];
  while (remaining.size) {
    let progressed = false;
    for (const [id, row] of remaining) {
      const parentId = row.parent_id != null ? Number(row.parent_id) : null;
      if (parentId === null || !remaining.has(parentId)) {
        ordered.push(row);
        remaining.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      for (const row of remaining.values()) ordered.push(row);
      break;
    }
  }
  return ordered;
}

function buildUpsertSql(table: string, cols: string[]): string {
  const placeholders = cols.map(() => '?').join(', ');
  const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`);
  const conflictClause = updates.length ? `ON CONFLICT(id) DO UPDATE SET ${updates.join(', ')}` : 'ON CONFLICT(id) DO NOTHING';
  return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ${conflictClause}`;
}

function sanitizeRestoredRow(table: string, row: Record<string, unknown>, restoredAt: string): Record<string, unknown> {
  if (table === 'mobile_devices') {
    const wasEnabled = Boolean(row.enabled);
    return {
      ...row,
      session_id: null,
      enabled: 0,
      disabled_reason: wasEnabled ? 'restored' : (row.disabled_reason ?? null),
      updated_at: restoredAt,
    };
  }
  if (table === 'mobile_push_attempts') {
    const status = String(row.status || '');
    if (status === 'pending' || status === 'sending') {
      return {
        ...row,
        status: 'canceled',
        error_code: 'restored',
        lease_token: null,
        lease_until: null,
        updated_at: restoredAt,
      };
    }
  }
  if (table === 'mobile_events') {
    const expiresAt = typeof row.expires_at === 'string' && row.expires_at < restoredAt ? row.expires_at : restoredAt;
    return { ...row, expires_at: expiresAt };
  }
  return row;
}

interface NonoD1Snapshot {
  kind: 'nono.d1-snapshot';
  version: 1;
  exportedAt: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

interface NodeskR2Snapshot {
  kind: 'nono.nodesk-r2-snapshot';
  version: 1;
  exportedAt: string;
  files: Array<{ path: string; contentBase64: string }>;
}

/**
 * Cloudflare D1 + R2 module adapters for `createBackupCenterService`.
 * Exports/restores portable JSON snapshots without `pg_dump` or local filesystem access.
 */
export function createCloudflareBackupModuleAdapters(options: {
  getDb: () => D1Database;
  nodeskStore: R2NodeskContentStore;
}): Record<BackupModule, BackupModuleAdapter> {
  const nono: BackupModuleAdapter = {
    module: 'nono',
    extension: 'json',
    contentType: 'application/json',
    async export() {
      const db = options.getDb();
      const tables: Record<string, Array<Record<string, unknown>>> = {};
      for (const table of NONO_BACKUP_TABLES) {
        const res = await db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>();
        tables[table] = res.results ?? [];
      }
      const snapshot: NonoD1Snapshot = {
        kind: 'nono.d1-snapshot',
        version: 1,
        exportedAt: new Date().toISOString(),
        tables,
      };
      return Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
    },
    async validate(body: Buffer) {
      let parsed: Partial<NonoD1Snapshot>;
      try {
        parsed = JSON.parse(body.toString('utf8')) as Partial<NonoD1Snapshot>;
      } catch {
        throw httpError(400, 'Invalid NoNo backup JSON');
      }
      if (parsed.kind !== 'nono.d1-snapshot' || parsed.version !== 1 || !parsed.tables || typeof parsed.tables !== 'object') {
        throw httpError(400, 'Unsupported NoNo backup format');
      }
      if (!Array.isArray(parsed.tables.users)) {
        throw httpError(400, 'NoNo backup is missing users table');
      }
    },
    async restore(_userId: number, body: Buffer) {
      await nono.validate(body);
      const snapshot = JSON.parse(body.toString('utf8')) as NonoD1Snapshot;
      const db = options.getDb();
      const restoredAt = new Date().toISOString();

      // Clear child tables in strict reverse FK order (works natively under Cloudflare D1's enforced foreign_keys = ON).
      // Preserve surviving `users` rows via UPSERT so active `auth_sessions` are never cascade-deleted mid-restore.
      const clearOrder = [...NONO_BACKUP_TABLES].reverse();
      await db.prepare('DELETE FROM links_fts').run();
      for (const table of clearOrder) {
        if (table === 'users') continue;
        if (table === 'folders') {
          await db.prepare('UPDATE folders SET parent_id = NULL').run();
        }
        await db.prepare(`DELETE FROM ${table}`).run();
      }

      const snapshotUserIds = (snapshot.tables.users ?? [])
        .map((u) => Number(u.id))
        .filter((id) => Number.isFinite(id));
      if (snapshotUserIds.length) {
        const placeholders = snapshotUserIds.map(() => '?').join(', ');
        await db.prepare(`DELETE FROM users WHERE id NOT IN (${placeholders})`).bind(...snapshotUserIds).run();
      } else {
        await db.prepare('DELETE FROM users').run();
      }

      for (const table of NONO_BACKUP_TABLES) {
        const rawRows = snapshot.tables[table];
        if (!Array.isArray(rawRows) || !rawRows.length) continue;
        const rows = table === 'folders' ? sortFoldersTopologically(rawRows) : rawRows;
        for (const rawRow of rows) {
          const row = sanitizeRestoredRow(table, rawRow, restoredAt);
          const cols = Object.keys(row).filter((c) => /^[a-z_][a-z0-9_]*$/.test(c));
          if (!cols.length) continue;
          const vals = cols.map((c) => row[c] ?? null);
          await db.prepare(buildUpsertSql(table, cols)).bind(...vals).run();
        }
      }

      // Rebuild CJK FTS5 index for all restored links.
      const links = await db.prepare('SELECT id, user_id, space_id, name, url, description, tags_json, search_text FROM links').all<Record<string, unknown>>();
      for (const l of links.results ?? []) {
        const searchText = String(l.search_text || buildSearchText({
          name: String(l.name || ''),
          url: String(l.url || ''),
          description: l.description ? String(l.description) : null,
          tags: JSON.parse(String(l.tags_json || '[]')),
        }));
        const tokens = tokenizeForCjkFts(searchText);
        await db
          .prepare('INSERT INTO links_fts (link_id, user_id, space_id, tokens) VALUES (?, ?, ?, ?)')
          .bind(Number(l.id), Number(l.user_id), Number(l.space_id), tokens)
          .run();
      }
    },
  };

  const nodesk: BackupModuleAdapter = {
    module: 'nodesk',
    extension: 'json',
    contentType: 'application/json',
    async export() {
      const files = await options.nodeskStore.listAllStored();
      const snapshot: NodeskR2Snapshot = {
        kind: 'nono.nodesk-r2-snapshot',
        version: 1,
        exportedAt: new Date().toISOString(),
        files: files.map((f) => ({ path: f.path, contentBase64: f.body.toString('base64') })),
      };
      return Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8');
    },
    async validate(body: Buffer) {
      let parsed: Partial<NodeskR2Snapshot>;
      try {
        parsed = JSON.parse(body.toString('utf8')) as Partial<NodeskR2Snapshot>;
      } catch {
        throw httpError(400, 'Invalid NoDesk backup JSON');
      }
      if (parsed.kind !== 'nono.nodesk-r2-snapshot' || parsed.version !== 1 || !Array.isArray(parsed.files)) {
        throw httpError(400, 'Unsupported NoDesk backup format');
      }
      for (const file of parsed.files) {
        if (!file || typeof file.path !== 'string' || typeof file.contentBase64 !== 'string') {
          throw httpError(400, 'Invalid NoDesk backup entry');
        }
        const normalized = normalizeNodeskLogicalPath(file.path);
        if (!isAllowedNodeskFile(normalized)) {
          throw httpError(400, `Disallowed NoDesk backup path: ${file.path}`);
        }
      }
    },
    async restore(_userId: number, body: Buffer) {
      await nodesk.validate(body);
      const snapshot = JSON.parse(body.toString('utf8')) as NodeskR2Snapshot;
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
      .prepare("SELECT id FROM users WHERE role = 'admin' AND is_owner = 1 ORDER BY id ASC LIMIT 1")
      .first<{ id: number }>();
    if (!row) throw httpError(503, 'An administrator account is required for backup');
    return row.id;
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
      const listed = await bucket.list({ prefix: R2_BACKUP_PREFIX });
      const records: BackupRecord[] = [];
      for (const obj of listed.objects) {
        if (!obj.key.endsWith('.meta.json')) continue;
        const meta = await bucket.get(obj.key);
        if (!meta) continue;
        try {
          records.push(JSON.parse(await meta.text()) as BackupRecord);
        } catch {
          // Skip malformed metadata
        }
      }
      return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async create() {
      const uid = await ownerId();
      if (await options.backupCenter.isWebDavConfigured()) {
        return batchToRecord(await options.backupCenter.backupToWebDav(uid));
      }
      const local = await options.backupCenter.createLocalBackup(uid, 'all');
      const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
      const sha256 = createHash('sha256').update(local.body).digest('hex');
      const record: BackupRecord = {
        kind: 'nono.full-backup',
        version: 4,
        id,
        filename: local.filename,
        createdAt: new Date().toISOString(),
        sourceCommit: options.sourceCommit || 'cloudflare-worker',
        size: local.body.length,
        sha256,
        status: 'verified',
        components: ['postgres', 'nodesk'],
        componentRecords: {},
      };
      const bucket = options.getBucket();
      await bucket.put(`${R2_BACKUP_PREFIX}${id}.json`, local.body, {
        httpMetadata: { contentType: 'application/json' },
      });
      await bucket.put(`${R2_BACKUP_PREFIX}${id}.meta.json`, JSON.stringify(record), {
        httpMetadata: { contentType: 'application/json' },
      });
      return record;
    },

    async remove(id: string) {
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
      const records = await this.list();
      const found = records.find((r) => r.id === id);
      if (!found) throw httpError(404, 'Backup not found');
      return found;
    },

    async drill() {
      throw httpError(400, 'Use the Backup Center restore API on Cloudflare deployments');
    },

    async restore() {
      throw httpError(400, 'Use the Backup Center restore API on Cloudflare deployments');
    },

    async resolveDownload(id: string) {
      if (await options.backupCenter.isWebDavConfigured()) {
        throw httpError(400, 'Use the Backup Center download API');
      }
      const bucket = options.getBucket();
      const [metaObj, dataObj] = await Promise.all([
        bucket.get(`${R2_BACKUP_PREFIX}${id}.meta.json`),
        bucket.get(`${R2_BACKUP_PREFIX}${id}.json`),
      ]);
      if (!metaObj || !dataObj) throw httpError(404, 'Backup not found');
      const record = JSON.parse(await metaObj.text()) as BackupRecord;
      const body = Buffer.from(await dataObj.arrayBuffer());
      return {
        record,
        path: `${R2_BACKUP_PREFIX}${id}.json`,
        filename: record.filename,
        size: body.length,
        contentType: 'application/json',
        body,
      } as unknown as Awaited<ReturnType<BackupService['resolveDownload']>>;
    },
  };
}
