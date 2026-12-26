import { randomUUID } from 'node:crypto';
import {
  emptyStatusCounts,
  type AttemptOutcome,
  type LeasedAttempt,
  type MobileDeviceCreate,
  type MobileDevicePatch,
  type MobileDeviceRecord,
  type MobileDeviceTx,
  type MobileDeviceWithSession,
  type MobileEventCreate,
  type MobileEventRecord,
  type MobileProvider,
  type MobilePushAttemptRecord,
  type MobilePushStatus,
  type MobileStore,
} from '../../../../packages/server/src/services/mobile-store.js';

interface DeviceRow {
  id: string;
  user_id: number;
  session_id: string | null;
  installation_id: string;
  provider: string;
  registration_ciphertext: string;
  registration_hash: string;
  revoke_token_hash: string;
  enabled: number;
  revoked_at: string | null;
  disabled_reason: string | null;
  app_version: string;
  last_registered_at: string;
  created_at: string;
  updated_at: string;
  session_expires_at?: string | null;
}

interface EventRow {
  id: number;
  user_id: number;
  source: string;
  event_id: string;
  severity: string;
  title: string;
  target_path: string;
  occurred_at: string;
  expires_at: string;
  created_at: string;
}

interface AttemptRow {
  id: string;
  event_row_id: number;
  device_id: string;
  user_id: number;
  status: string;
  attempts: number;
  next_attempt_at: string;
  lease_until: string | null;
  lease_token: string | null;
  provider_message_id: string | null;
  error_code: string | null;
  accepted_at: string | null;
  opened_at: string | null;
  created_at: string;
  updated_at: string;
}

function toDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

function mapDevice(row: DeviceRow): MobileDeviceRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sessionId: row.session_id,
    installationId: row.installation_id,
    provider: row.provider as MobileProvider,
    registrationCiphertext: row.registration_ciphertext,
    registrationHash: row.registration_hash,
    revokeTokenHash: row.revoke_token_hash,
    enabled: Boolean(row.enabled),
    revokedAt: toDate(row.revoked_at),
    disabledReason: row.disabled_reason,
    appVersion: row.app_version,
    lastRegisteredAt: new Date(row.last_registered_at),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapDeviceWithSession(row: DeviceRow): MobileDeviceWithSession {
  return {
    ...mapDevice(row),
    sessionExpiresAt: toDate(row.session_expires_at),
  };
}

function mapEvent(row: EventRow): MobileEventRecord {
  return {
    id: row.id,
    userId: row.user_id,
    source: row.source,
    eventId: row.event_id,
    severity: row.severity as MobileEventRecord['severity'],
    title: row.title,
    targetPath: row.target_path,
    occurredAt: new Date(row.occurred_at),
    expiresAt: new Date(row.expires_at),
    createdAt: new Date(row.created_at),
  };
}

function mapAttempt(row: AttemptRow): MobilePushAttemptRecord {
  return {
    id: row.id,
    eventRowId: row.event_row_id,
    deviceId: row.device_id,
    userId: row.user_id,
    status: row.status as MobilePushStatus,
    attempts: row.attempts,
    nextAttemptAt: new Date(row.next_attempt_at),
    leaseUntil: toDate(row.lease_until),
    leaseToken: row.lease_token,
    providerMessageId: row.provider_message_id,
    errorCode: row.error_code,
    acceptedAt: toDate(row.accepted_at),
    openedAt: toDate(row.opened_at),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export function createD1MobileStore(getDb: () => D1Database): MobileStore {
  const db = () => getDb();

  const txImpl: MobileDeviceTx = {
    async sessionExpiresAt(sessionId) {
      const row = await db()
        .prepare('SELECT expires_at FROM auth_sessions WHERE id = ?')
        .bind(sessionId)
        .first<{ expires_at: string }>();
      return row ? new Date(row.expires_at) : null;
    },
    async findDeviceByHash(provider, registrationHash) {
      const row = await db()
        .prepare(
          `SELECT d.*, s.expires_at AS session_expires_at
             FROM mobile_devices d
             LEFT JOIN auth_sessions s ON s.id = d.session_id
            WHERE d.provider = ? AND d.registration_hash = ?`,
        )
        .bind(provider, registrationHash)
        .first<DeviceRow>();
      return row ? mapDeviceWithSession(row) : null;
    },
    async findDeviceByInstallation(userId, installationId) {
      const row = await db()
        .prepare('SELECT * FROM mobile_devices WHERE user_id = ? AND installation_id = ?')
        .bind(userId, installationId)
        .first<DeviceRow>();
      return row ? mapDevice(row) : null;
    },
    async countDevices(userId) {
      const row = await db()
        .prepare('SELECT COUNT(*) AS c FROM mobile_devices WHERE user_id = ?')
        .bind(userId)
        .first<{ c: number }>();
      return Number(row?.c ?? 0);
    },
    async createDevice(input: MobileDeviceCreate) {
      const id = randomUUID();
      const now = new Date().toISOString();
      await db()
        .prepare(
          `INSERT INTO mobile_devices (
             id, user_id, session_id, installation_id, provider,
             registration_ciphertext, registration_hash, revoke_token_hash,
             enabled, revoked_at, disabled_reason, app_version,
             last_registered_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          input.userId,
          input.sessionId,
          input.installationId,
          input.provider,
          input.registrationCiphertext,
          input.registrationHash,
          input.revokeTokenHash,
          input.appVersion,
          input.lastRegisteredAt.toISOString(),
          now,
          now,
        )
        .run();
      const row = await db().prepare('SELECT * FROM mobile_devices WHERE id = ?').bind(id).first<DeviceRow>();
      return mapDevice(row!);
    },
    async updateDevice(id: string, patch: MobileDevicePatch) {
      const current = await db().prepare('SELECT * FROM mobile_devices WHERE id = ?').bind(id).first<DeviceRow>();
      if (!current) throw Object.assign(new Error('Device not found'), { statusCode: 404 });
      const now = new Date().toISOString();
      await db()
        .prepare(
          `UPDATE mobile_devices
              SET session_id = ?, installation_id = ?, provider = ?,
                  registration_ciphertext = ?, registration_hash = ?, revoke_token_hash = ?,
                  enabled = ?, revoked_at = ?, disabled_reason = ?, app_version = ?,
                  last_registered_at = ?, updated_at = ?
            WHERE id = ?`,
        )
        .bind(
          patch.sessionId !== undefined ? patch.sessionId : current.session_id,
          patch.installationId ?? current.installation_id,
          patch.provider ?? current.provider,
          patch.registrationCiphertext ?? current.registration_ciphertext,
          patch.registrationHash ?? current.registration_hash,
          patch.revokeTokenHash ?? current.revoke_token_hash,
          patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : current.enabled,
          patch.revokedAt !== undefined ? (patch.revokedAt ? patch.revokedAt.toISOString() : null) : current.revoked_at,
          patch.disabledReason !== undefined ? patch.disabledReason : current.disabled_reason,
          patch.appVersion ?? current.app_version,
          patch.lastRegisteredAt ? patch.lastRegisteredAt.toISOString() : current.last_registered_at,
          now,
          id,
        )
        .run();
      const updated = await db().prepare('SELECT * FROM mobile_devices WHERE id = ?').bind(id).first<DeviceRow>();
      return mapDevice(updated!);
    },
    async deleteDevice(id: string) {
      await db().prepare('DELETE FROM mobile_devices WHERE id = ?').bind(id).run();
    },
  };

  return {
    async transaction<T>(action: (tx: MobileDeviceTx) => Promise<T>): Promise<T> {
      return action(txImpl);
    },

    async getDevice(id: string) {
      const row = await db()
        .prepare(
          `SELECT d.*, s.expires_at AS session_expires_at
             FROM mobile_devices d
             LEFT JOIN auth_sessions s ON s.id = d.session_id
            WHERE d.id = ?`,
        )
        .bind(id)
        .first<DeviceRow>();
      return row ? mapDeviceWithSession(row) : null;
    },

    async listDevices(userId: number) {
      const rows = await db()
        .prepare(
          `SELECT d.*, s.expires_at AS session_expires_at
             FROM mobile_devices d
             LEFT JOIN auth_sessions s ON s.id = d.session_id
            WHERE d.user_id = ?
            ORDER BY d.created_at DESC`,
        )
        .bind(userId)
        .all<DeviceRow>();
      return (rows.results ?? []).map(mapDeviceWithSession);
    },

    async deleteOwnedDevice(userId: number, id: string) {
      const res = await db()
        .prepare('DELETE FROM mobile_devices WHERE id = ? AND user_id = ?')
        .bind(id, userId)
        .run();
      return Number(res.meta.changes ?? 0) > 0;
    },

    async disableDevice(id: string, reason: string, at: Date, revoke: boolean) {
      const iso = at.toISOString();
      await db()
        .prepare(
          `UPDATE mobile_devices
              SET enabled = 0, disabled_reason = ?, revoked_at = COALESCE(?, revoked_at), updated_at = ?
            WHERE id = ?`,
        )
        .bind(reason, revoke ? iso : null, iso, id)
        .run();
    },

    async eligibleDevices(userId: number, now: Date) {
      const rows = await db()
        .prepare(
          `SELECT d.*
             FROM mobile_devices d
             JOIN auth_sessions s ON s.id = d.session_id
            WHERE d.user_id = ? AND d.enabled = 1 AND d.revoked_at IS NULL AND s.expires_at > ?`,
        )
        .bind(userId, now.toISOString())
        .all<DeviceRow>();
      return (rows.results ?? []).map(mapDevice);
    },

    async eligibleDeviceUserIds(now: Date) {
      const rows = await db()
        .prepare(
          `SELECT DISTINCT d.user_id
             FROM mobile_devices d
             JOIN auth_sessions s ON s.id = d.session_id
            WHERE d.enabled = 1 AND d.revoked_at IS NULL AND s.expires_at > ?`,
        )
        .bind(now.toISOString())
        .all<{ user_id: number }>();
      return (rows.results ?? []).map((r) => r.user_id);
    },

    async upsertEvent(input: MobileEventCreate) {
      const now = new Date().toISOString();
      const inserted = await db()
        .prepare(
          `INSERT OR IGNORE INTO mobile_events (
             user_id, source, event_id, severity, title, target_path, occurred_at, expires_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.userId,
          input.source,
          input.eventId,
          input.severity,
          input.title,
          input.targetPath,
          input.occurredAt.toISOString(),
          input.expiresAt.toISOString(),
          now,
        )
        .run();
      const row = await db()
        .prepare('SELECT * FROM mobile_events WHERE user_id = ? AND source = ? AND event_id = ?')
        .bind(input.userId, input.source, input.eventId)
        .first<EventRow>();
      return { event: mapEvent(row!), created: Number(inserted.meta.changes ?? 0) > 0 };
    },

    async createAttempts(event: MobileEventRecord, deviceIds: string[], now: Date) {
      let created = 0;
      const iso = now.toISOString();
      for (const deviceId of deviceIds) {
        const res = await db()
          .prepare(
            `INSERT OR IGNORE INTO mobile_push_attempts (
               id, event_row_id, device_id, user_id, status, attempts, next_attempt_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
          )
          .bind(randomUUID(), event.id, deviceId, event.userId, iso, iso, iso)
          .run();
        created += Number(res.meta.changes ?? 0);
      }
      return created;
    },

    async leaseAttempts(now: Date, limit: number, leaseUntil: Date, leaseToken: string) {
      const nowIso = now.toISOString();
      const leaseIso = leaseUntil.toISOString();
      const candidates = await db()
        .prepare(
          `SELECT id FROM mobile_push_attempts
            WHERE (status = 'pending' AND next_attempt_at <= ?)
               OR (status = 'sending' AND lease_until IS NOT NULL AND lease_until <= ?)
            ORDER BY next_attempt_at ASC
            LIMIT ?`,
        )
        .bind(nowIso, nowIso, limit)
        .all<{ id: string }>();

      const leased: LeasedAttempt[] = [];
      for (const { id } of candidates.results ?? []) {
        const res = await db()
          .prepare(
            `UPDATE mobile_push_attempts
                SET status = 'sending', attempts = attempts + 1, lease_token = ?, lease_until = ?, updated_at = ?
              WHERE id = ?
                AND ((status = 'pending' AND next_attempt_at <= ?)
                  OR (status = 'sending' AND lease_until IS NOT NULL AND lease_until <= ?))`,
          )
          .bind(leaseToken, leaseIso, nowIso, id, nowIso, nowIso)
          .run();
        if (!res.meta.changes) continue;

        const attemptRow = await db().prepare('SELECT * FROM mobile_push_attempts WHERE id = ?').bind(id).first<AttemptRow>();
        if (!attemptRow) continue;
        const [eventRow, deviceRow] = await Promise.all([
          db().prepare('SELECT * FROM mobile_events WHERE id = ?').bind(attemptRow.event_row_id).first<EventRow>(),
          db()
            .prepare(
              `SELECT d.*, s.expires_at AS session_expires_at
                 FROM mobile_devices d
                 LEFT JOIN auth_sessions s ON s.id = d.session_id
                WHERE d.id = ?`,
            )
            .bind(attemptRow.device_id)
            .first<DeviceRow>(),
        ]);
        if (eventRow && deviceRow) {
          leased.push({
            attempt: mapAttempt(attemptRow),
            event: mapEvent(eventRow),
            device: mapDeviceWithSession(deviceRow),
          });
        }
      }
      return leased;
    },

    async finishAttempt(id: string, leaseToken: string, patch: AttemptOutcome, now: Date) {
      const iso = now.toISOString();
      let res: D1Result<unknown>;
      if (patch.status === 'accepted') {
        res = await db()
          .prepare(
            `UPDATE mobile_push_attempts
                SET status = 'accepted', provider_message_id = ?, accepted_at = ?, lease_token = NULL, lease_until = NULL, updated_at = ?
              WHERE id = ? AND lease_token = ?`,
          )
          .bind(patch.providerMessageId, iso, iso, id, leaseToken)
          .run();
      } else if (patch.status === 'pending') {
        res = await db()
          .prepare(
            `UPDATE mobile_push_attempts
                SET status = 'pending', next_attempt_at = ?, error_code = ?, lease_token = NULL, lease_until = NULL, updated_at = ?
              WHERE id = ? AND lease_token = ?`,
          )
          .bind(patch.nextAttemptAt.toISOString(), patch.errorCode, iso, id, leaseToken)
          .run();
      } else {
        res = await db()
          .prepare(
            `UPDATE mobile_push_attempts
                SET status = ?, error_code = ?, lease_token = NULL, lease_until = NULL, updated_at = ?
              WHERE id = ? AND lease_token = ?`,
          )
          .bind(patch.status, patch.errorCode, iso, id, leaseToken)
          .run();
      }
      return Number(res.meta.changes ?? 0) === 1;
    },

    async expireAttempts(now: Date) {
      const iso = now.toISOString();
      const res = await db()
        .prepare(
          `UPDATE mobile_push_attempts
              SET status = 'expired', error_code = 'expired', updated_at = ?
            WHERE status = 'pending'
              AND event_row_id IN (SELECT id FROM mobile_events WHERE expires_at <= ?)`,
        )
        .bind(iso, iso)
        .run();
      return Number(res.meta.changes ?? 0);
    },

    async cancelInactiveEvents(userId: number, sources: string[], activeEventIds: string[], now: Date, code: string) {
      if (!sources.length) return 0;
      const iso = now.toISOString();
      const srcPlaceholders = sources.map(() => '?').join(', ');
      if (activeEventIds.length === 0) {
        const res = await db()
          .prepare(
            `UPDATE mobile_push_attempts
                SET status = 'canceled', error_code = ?, updated_at = ?
              WHERE user_id = ? AND status = 'pending'
                AND event_row_id IN (SELECT id FROM mobile_events WHERE user_id = ? AND source IN (${srcPlaceholders}))`,
          )
          .bind(code, iso, userId, userId, ...sources)
          .run();
        return Number(res.meta.changes ?? 0);
      }
      const evPlaceholders = activeEventIds.map(() => '?').join(', ');
      const res = await db()
        .prepare(
          `UPDATE mobile_push_attempts
              SET status = 'canceled', error_code = ?, updated_at = ?
            WHERE user_id = ? AND status = 'pending'
              AND event_row_id IN (
                SELECT id FROM mobile_events
                 WHERE user_id = ? AND source IN (${srcPlaceholders}) AND event_id NOT IN (${evPlaceholders})
              )`,
        )
        .bind(code, iso, userId, userId, ...sources, ...activeEventIds)
        .run();
      return Number(res.meta.changes ?? 0);
    },

    async purgeEvents(expiredBefore: Date) {
      const res = await db()
        .prepare('DELETE FROM mobile_events WHERE expires_at < ?')
        .bind(expiredBefore.toISOString())
        .run();
      return Number(res.meta.changes ?? 0);
    },

    async findEvent(userId: number, eventId: string) {
      const row = await db()
        .prepare('SELECT * FROM mobile_events WHERE user_id = ? AND event_id = ?')
        .bind(userId, eventId)
        .first<EventRow>();
      return row ? mapEvent(row) : null;
    },

    async findAttempt(eventRowId: number, deviceId: string) {
      const row = await db()
        .prepare('SELECT * FROM mobile_push_attempts WHERE event_row_id = ? AND device_id = ?')
        .bind(eventRowId, deviceId)
        .first<AttemptRow>();
      return row ? mapAttempt(row) : null;
    },

    async markOpened(attemptId: string, at: Date) {
      const iso = at.toISOString();
      await db()
        .prepare('UPDATE mobile_push_attempts SET opened_at = COALESCE(opened_at, ?), updated_at = ? WHERE id = ?')
        .bind(iso, iso, attemptId)
        .run();
    },

    async listAttempts(userId: number, limit: number) {
      const rows = await db()
        .prepare(
          `SELECT a.*,
                  e.id AS e_id, e.user_id AS e_user_id, e.source AS e_source, e.event_id AS e_event_id,
                  e.severity AS e_severity, e.title AS e_title, e.target_path AS e_target_path,
                  e.occurred_at AS e_occurred_at, e.expires_at AS e_expires_at, e.created_at AS e_created_at
             FROM mobile_push_attempts a
             JOIN mobile_events e ON e.id = a.event_row_id
            WHERE a.user_id = ?
            ORDER BY a.updated_at DESC
            LIMIT ?`,
        )
        .bind(userId, limit)
        .all<AttemptRow & Record<string, unknown>>();
      return (rows.results ?? []).map((row) => ({
        ...mapAttempt(row),
        event: {
          id: Number(row.e_id),
          userId: Number(row.e_user_id),
          source: String(row.e_source),
          eventId: String(row.e_event_id),
          severity: String(row.e_severity) as MobileEventRecord['severity'],
          title: String(row.e_title),
          targetPath: String(row.e_target_path),
          occurredAt: new Date(String(row.e_occurred_at)),
          expiresAt: new Date(String(row.e_expires_at)),
          createdAt: new Date(String(row.e_created_at)),
        },
      }));
    },

    async countAttempts(userId: number) {
      const counts = emptyStatusCounts();
      const rows = await db()
        .prepare('SELECT status, COUNT(*) AS c FROM mobile_push_attempts WHERE user_id = ? GROUP BY status')
        .bind(userId)
        .all<{ status: string; c: number }>();
      for (const row of rows.results ?? []) {
        if (row.status in counts) counts[row.status as MobilePushStatus] = Number(row.c);
      }
      return counts;
    },
  };
}
