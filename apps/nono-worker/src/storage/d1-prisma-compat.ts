import type { McpGrant, McpToken, PrismaClient } from '../../../../packages/server/src/generated/prisma/client.js';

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

interface McpGrantRow {
  id: string;
  user_id: number;
  space_id: number;
  all_spaces: number;
  client_id: string;
  redirect_uri: string;
  resource: string;
  scopes_json: string;
  challenge: string;
  code_hash: string | null;
  access_hash: string | null;
  refresh_hash: string | null;
  access_until: string | null;
  expires_at: string;
  created_at: string;
}

interface McpTokenRow {
  id: string;
  user_id: number;
  name: string;
  token_hash: string;
  suffix: string;
  scopes_json: string;
  resource: string;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

interface NotificationStateRow {
  id: number;
  user_id: number;
  key: string;
  read_at: string | null;
  dismissed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface NotificationChannelRow {
  id: number;
  user_id: number;
  type: string;
  name: string;
  enabled: number;
  min_severity: string;
  link_digest: number;
  config_json: string;
  last_success_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface NotificationDeliveryRow {
  id: number;
  user_id: number;
  channel_id: number;
  key: string;
  source: string;
  title: string;
  status: string;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  channel_name?: string;
  channel_type?: string;
}

function mapGrant(row: McpGrantRow): McpGrant {
  return {
    id: row.id,
    userId: row.user_id,
    spaceId: row.space_id,
    allSpaces: Boolean(row.all_spaces),
    clientId: row.client_id,
    redirectUri: row.redirect_uri,
    resource: row.resource,
    scopes: parseJson<string[]>(row.scopes_json, []),
    challenge: row.challenge,
    codeHash: row.code_hash,
    accessHash: row.access_hash,
    refreshHash: row.refresh_hash,
    accessUntil: toDate(row.access_until),
    expiresAt: new Date(row.expires_at),
    createdAt: new Date(row.created_at),
  };
}

function mapMcpToken(row: McpTokenRow): McpToken {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    tokenHash: row.token_hash,
    suffix: row.suffix,
    scopes: parseJson<string[]>(row.scopes_json, []),
    resource: row.resource,
    expiresAt: toDate(row.expires_at),
    lastUsedAt: toDate(row.last_used_at),
    createdAt: new Date(row.created_at),
  };
}

function mapChannel(row: NotificationChannelRow) {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    name: row.name,
    enabled: Boolean(row.enabled),
    minSeverity: row.min_severity,
    linkDigest: Boolean(row.link_digest),
    config: parseJson<Record<string, unknown>>(row.config_json, {}),
    lastSuccessAt: toDate(row.last_success_at),
    lastError: row.last_error,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapDelivery(row: NotificationDeliveryRow) {
  return {
    id: row.id,
    userId: row.user_id,
    channelId: row.channel_id,
    key: row.key,
    source: row.source,
    title: row.title,
    status: row.status,
    error: row.error,
    attempts: row.attempts,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    ...(row.channel_name !== undefined ? { channel: { name: row.channel_name, type: row.channel_type! } } : {}),
  };
}

/**
 * Minimal Prisma-compatible facade over Cloudflare D1 for the handful of routes/services
 * (MCP OAuth grants, MCP device tokens, Notifications & Notification Channels) that query
 * `services.prisma` directly instead of `services.repo`.
 */
export function createD1PrismaCompat(getDb: () => D1Database): PrismaClient {
  const db = () => getDb();

  const compat = {
    async $queryRawUnsafe(sql: string) {
      if (sql.trim().toUpperCase() === 'SELECT 1') {
        const res = await db().prepare('SELECT 1 AS ok').first();
        return [res];
      }
      const res = await db().prepare(sql).all();
      return res.results ?? [];
    },

    user: {
      async findFirst(args: { where?: { role?: string; isOwner?: boolean }; orderBy?: unknown; select?: unknown } = {}) {
        const clauses: string[] = [];
        const binds: unknown[] = [];
        if (args.where?.role) { clauses.push('role = ?'); binds.push(args.where.role); }
        if (args.where?.isOwner !== undefined) { clauses.push('is_owner = ?'); binds.push(args.where.isOwner ? 1 : 0); }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const row = await db().prepare(`SELECT * FROM users ${whereSql} ORDER BY id ASC LIMIT 1`).bind(...binds).first<Record<string, unknown>>();
        if (!row) return null;
        return {
          id: Number(row.id),
          username: String(row.username),
          email: String(row.email),
          displayName: String(row.display_name),
          role: String(row.role),
          isOwner: Boolean(row.is_owner),
          status: String(row.status),
        };
      },
      async findUnique(args: { where: { id: number } }) {
        const row = await db().prepare('SELECT * FROM users WHERE id = ?').bind(args.where.id).first<Record<string, unknown>>();
        if (!row) return null;
        return {
          id: Number(row.id),
          username: String(row.username),
          email: String(row.email),
          displayName: String(row.display_name),
          role: String(row.role),
          isOwner: Boolean(row.is_owner),
          status: String(row.status),
        };
      },
    },

    link: {
      async findMany(args: {
        where?: { folder?: { userId?: number }; healthCheckEnabled?: boolean; healthStatus?: { in?: string[] } };
        take?: number;
      } = {}) {
        const userId = args.where?.folder?.userId;
        const statuses = args.where?.healthStatus?.in ?? [];
        if (!userId || !statuses.length) return [];
        const placeholders = statuses.map(() => '?').join(', ');
        const rows = await db()
          .prepare(
            `SELECT l.id, l.name, l.url, l.health_status, l.health_status_code, l.health_reason,
                    l.health_final_url, l.health_checked_at, f.name AS folder_name, f.space_id AS folder_space_id,
                    s.ordinal AS space_ordinal, s.appearance_json AS space_appearance, st.settings_json AS site_settings
               FROM links l
               JOIN folders f ON f.id = l.folder_id
               JOIN spaces s ON s.id = f.space_id
               LEFT JOIN sites st ON st.user_id = s.user_id AND s.ordinal = 1
              WHERE f.user_id = ? AND s.archived_at IS NULL
                AND l.health_check_enabled = 1
                AND l.health_status IN (${placeholders})
              ORDER BY l.health_checked_at DESC, l.id DESC
              LIMIT ?`,
          )
          .bind(userId, ...statuses, args.take ?? 100)
          .all<Record<string, unknown>>();
        return (rows.results ?? []).map((row) => {
          const ordinal = Number(row.space_ordinal ?? 0);
          let parsedAppearance: Record<string, unknown> = {};
          if (ordinal === 1 && typeof row.site_settings === 'string' && row.site_settings) {
            try { parsedAppearance = { settings: JSON.parse(row.site_settings) }; } catch { parsedAppearance = {}; }
          } else if (typeof row.space_appearance === 'string' && row.space_appearance) {
            try { parsedAppearance = JSON.parse(row.space_appearance) as Record<string, unknown>; } catch { parsedAppearance = {}; }
          }
          return {
            id: Number(row.id),
            name: String(row.name),
            url: String(row.url),
            healthStatus: row.health_status ? String(row.health_status) : null,
            healthStatusCode: row.health_status_code != null ? Number(row.health_status_code) : null,
            healthReason: row.health_reason ? String(row.health_reason) : null,
            healthFinalUrl: row.health_final_url ? String(row.health_final_url) : null,
            healthCheckedAt: toDate(row.health_checked_at as string | null),
            folder: {
              name: String(row.folder_name),
              spaceId: Number(row.folder_space_id),
              space: { ordinal, appearance: parsedAppearance },
            },
          };
        });
      },
    },

    mcpGrant: {
      async deleteMany(args: { where?: { userId?: number; id?: string; expiresAt?: { lte?: Date } } }) {
        const clauses: string[] = [];
        const binds: unknown[] = [];
        if (args.where?.userId !== undefined) { clauses.push('user_id = ?'); binds.push(args.where.userId); }
        if (args.where?.id !== undefined) { clauses.push('id = ?'); binds.push(args.where.id); }
        if (args.where?.expiresAt?.lte) { clauses.push('expires_at <= ?'); binds.push(args.where.expiresAt.lte.toISOString()); }
        const sql = clauses.length ? `DELETE FROM mcp_grants WHERE ${clauses.join(' AND ')}` : 'DELETE FROM mcp_grants';
        const res = await db().prepare(sql).bind(...binds).run();
        return { count: Number(res.meta.changes ?? 0) };
      },
      async create(args: { data: McpGrant }) {
        const d = args.data;
        await db()
          .prepare(
            `INSERT INTO mcp_grants (
               id, user_id, space_id, all_spaces, client_id, redirect_uri, resource, scopes_json,
               challenge, code_hash, access_hash, refresh_hash, access_until, expires_at, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            d.id,
            d.userId,
            d.spaceId,
            d.allSpaces ? 1 : 0,
            d.clientId,
            d.redirectUri,
            d.resource,
            JSON.stringify(d.scopes),
            d.challenge,
            d.codeHash ?? null,
            d.accessHash ?? null,
            d.refreshHash ?? null,
            toIso(d.accessUntil),
            d.expiresAt.toISOString(),
            d.createdAt.toISOString(),
          )
          .run();
        return d;
      },
      async findFirst(args: { where: Record<string, string | null | undefined> }) {
        const mapCol: Record<string, string> = { codeHash: 'code_hash', accessHash: 'access_hash', refreshHash: 'refresh_hash' };
        const [k, v] = Object.entries(args.where)[0] ?? [];
        if (!k || !mapCol[k] || !v) return null;
        const row = await db().prepare(`SELECT * FROM mcp_grants WHERE ${mapCol[k]} = ? LIMIT 1`).bind(v).first<McpGrantRow>();
        return row ? mapGrant(row) : null;
      },
      async updateMany(args: { where: Record<string, unknown>; data: Partial<McpGrant> }) {
        const mapCol: Record<string, string> = {
          id: 'id',
          codeHash: 'code_hash',
          accessHash: 'access_hash',
          refreshHash: 'refresh_hash',
        };
        const setParts: string[] = [];
        const binds: unknown[] = [];
        if ('codeHash' in args.data) { setParts.push('code_hash = ?'); binds.push(args.data.codeHash ?? null); }
        if ('accessHash' in args.data) { setParts.push('access_hash = ?'); binds.push(args.data.accessHash ?? null); }
        if ('refreshHash' in args.data) { setParts.push('refresh_hash = ?'); binds.push(args.data.refreshHash ?? null); }
        if ('scopes' in args.data && args.data.scopes) { setParts.push('scopes_json = ?'); binds.push(JSON.stringify(args.data.scopes)); }
        if ('accessUntil' in args.data) { setParts.push('access_until = ?'); binds.push(toIso(args.data.accessUntil)); }
        if ('expiresAt' in args.data && args.data.expiresAt) { setParts.push('expires_at = ?'); binds.push(args.data.expiresAt.toISOString()); }
        if (!setParts.length) return { count: 0 };

        const whereParts: string[] = [];
        for (const [k, v] of Object.entries(args.where)) {
          if (k === 'expiresAt' && v && typeof v === 'object' && 'gt' in v) {
            whereParts.push('expires_at > ?');
            binds.push(((v as { gt: Date }).gt).toISOString());
          } else if (mapCol[k]) {
            whereParts.push(`${mapCol[k]} = ?`);
            binds.push(v);
          }
        }
        const res = await db()
          .prepare(`UPDATE mcp_grants SET ${setParts.join(', ')} WHERE ${whereParts.join(' AND ')}`)
          .bind(...binds)
          .run();
        return { count: Number(res.meta.changes ?? 0) };
      },
      async findMany(args: { where: { userId: number; expiresAt?: { gt?: Date } } }) {
        const clauses = ['user_id = ?'];
        const binds: unknown[] = [args.where.userId];
        if (args.where.expiresAt?.gt) {
          clauses.push('expires_at > ?');
          binds.push(args.where.expiresAt.gt.toISOString());
        }
        const rows = await db()
          .prepare(`SELECT * FROM mcp_grants WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`)
          .bind(...binds)
          .all<McpGrantRow>();
        return (rows.results ?? []).map(mapGrant);
      },
    },

    mcpToken: {
      async findMany(args: { where: { userId: number } }) {
        const rows = await db()
          .prepare('SELECT * FROM mcp_tokens WHERE user_id = ? ORDER BY created_at DESC')
          .bind(args.where.userId)
          .all<McpTokenRow>();
        return (rows.results ?? []).map(mapMcpToken);
      },
      async findUnique(args: { where: { tokenHash: string } }) {
        const row = await db()
          .prepare('SELECT * FROM mcp_tokens WHERE token_hash = ?')
          .bind(args.where.tokenHash)
          .first<McpTokenRow>();
        return row ? mapMcpToken(row) : null;
      },
      async create(args: { data: McpToken }) {
        const d = args.data;
        await db()
          .prepare(
            `INSERT INTO mcp_tokens (id, user_id, name, token_hash, suffix, scopes_json, resource, expires_at, last_used_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            d.id,
            d.userId,
            d.name,
            d.tokenHash,
            d.suffix,
            JSON.stringify(d.scopes),
            d.resource,
            toIso(d.expiresAt),
            toIso(d.lastUsedAt),
            d.createdAt.toISOString(),
          )
          .run();
        return d;
      },
      async updateMany(args: { where: { id: string }; data: { lastUsedAt?: Date } }) {
        const res = await db()
          .prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?')
          .bind(toIso(args.data.lastUsedAt), args.where.id)
          .run();
        return { count: Number(res.meta.changes ?? 0) };
      },
      async deleteMany(args: { where: { id?: string; userId?: number } }) {
        const clauses: string[] = [];
        const binds: unknown[] = [];
        if (args.where.id) { clauses.push('id = ?'); binds.push(args.where.id); }
        if (args.where.userId !== undefined) { clauses.push('user_id = ?'); binds.push(args.where.userId); }
        const res = await db().prepare(`DELETE FROM mcp_tokens WHERE ${clauses.join(' AND ')}`).bind(...binds).run();
        return { count: Number(res.meta.changes ?? 0) };
      },
    },

    notificationState: {
      async findMany(args: { where: { userId: number; key?: { in?: string[] } } }) {
        const keys = args.where.key?.in ?? [];
        if (!keys.length) return [];
        const placeholders = keys.map(() => '?').join(', ');
        const rows = await db()
          .prepare(`SELECT * FROM notification_states WHERE user_id = ? AND key IN (${placeholders})`)
          .bind(args.where.userId, ...keys)
          .all<NotificationStateRow>();
        return (rows.results ?? []).map((row) => ({
          id: row.id,
          userId: row.user_id,
          key: row.key,
          readAt: toDate(row.read_at),
          dismissedAt: toDate(row.dismissed_at),
        }));
      },
      async upsert(args: {
        where: { userId_key: { userId: number; key: string } };
        create: { userId: number; key: string; readAt?: Date | null; dismissedAt?: Date | null };
        update: { readAt?: Date | null; dismissedAt?: Date | null };
      }) {
        const now = new Date().toISOString();
        const { userId, key } = args.where.userId_key;
        const existing = await db()
          .prepare('SELECT * FROM notification_states WHERE user_id = ? AND key = ?')
          .bind(userId, key)
          .first<NotificationStateRow>();
        if (existing) {
          const readAt = 'readAt' in args.update ? toIso(args.update.readAt) : existing.read_at;
          const dismissedAt = 'dismissedAt' in args.update ? toIso(args.update.dismissedAt) : existing.dismissed_at;
          await db()
            .prepare('UPDATE notification_states SET read_at = ?, dismissed_at = ?, updated_at = ? WHERE id = ?')
            .bind(readAt, dismissedAt, now, existing.id)
            .run();
        } else {
          await db()
            .prepare(
              'INSERT INTO notification_states (user_id, key, read_at, dismissed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            )
            .bind(userId, key, toIso(args.create.readAt), toIso(args.create.dismissedAt), now, now)
            .run();
        }
      },
    },

    notificationChannel: {
      async findFirst(args: { where: { id: number; userId: number } }) {
        const row = await db()
          .prepare('SELECT * FROM notification_channels WHERE id = ? AND user_id = ?')
          .bind(args.where.id, args.where.userId)
          .first<NotificationChannelRow>();
        return row ? mapChannel(row) : null;
      },
      async findMany(args: { where?: { userId?: number; enabled?: boolean; linkDigest?: boolean }; distinct?: string[] } = {}) {
        const clauses: string[] = [];
        const binds: unknown[] = [];
        if (args.where?.userId !== undefined) { clauses.push('user_id = ?'); binds.push(args.where.userId); }
        if (args.where?.enabled !== undefined) { clauses.push('enabled = ?'); binds.push(args.where.enabled ? 1 : 0); }
        if (args.where?.linkDigest !== undefined) { clauses.push('link_digest = ?'); binds.push(args.where.linkDigest ? 1 : 0); }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        if (args.distinct?.includes('userId')) {
          const rows = await db().prepare(`SELECT DISTINCT user_id FROM notification_channels ${whereSql}`).bind(...binds).all<{ user_id: number }>();
          return (rows.results ?? []).map((r) => ({ userId: r.user_id }));
        }
        const rows = await db()
          .prepare(`SELECT * FROM notification_channels ${whereSql} ORDER BY id ASC`)
          .bind(...binds)
          .all<NotificationChannelRow>();
        return (rows.results ?? []).map(mapChannel);
      },
      async count(args: { where: { userId: number } }) {
        const row = await db()
          .prepare('SELECT COUNT(*) AS c FROM notification_channels WHERE user_id = ?')
          .bind(args.where.userId)
          .first<{ c: number }>();
        return Number(row?.c ?? 0);
      },
      async create(args: { data: { userId: number; type: string; name: string; enabled: boolean; minSeverity: string; linkDigest: boolean; config: object } }) {
        const now = new Date().toISOString();
        const d = args.data;
        const res = await db()
          .prepare(
            `INSERT INTO notification_channels (user_id, type, name, enabled, min_severity, link_digest, config_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(d.userId, d.type, d.name, d.enabled ? 1 : 0, d.minSeverity, d.linkDigest ? 1 : 0, JSON.stringify(d.config), now, now)
          .run();
        const row = await db().prepare('SELECT * FROM notification_channels WHERE id = ?').bind(Number(res.meta.last_row_id)).first<NotificationChannelRow>();
        return mapChannel(row!);
      },
      async update(args: { where: { id: number }; data: Record<string, unknown> }) {
        const current = await db().prepare('SELECT * FROM notification_channels WHERE id = ?').bind(args.where.id).first<NotificationChannelRow>();
        if (!current) throw Object.assign(new Error('Notification channel not found'), { statusCode: 404 });
        const d = args.data;
        const now = new Date().toISOString();
        await db()
          .prepare(
            `UPDATE notification_channels
                SET name = ?, enabled = ?, min_severity = ?, link_digest = ?, config_json = ?,
                    last_success_at = ?, last_error = ?, updated_at = ?
              WHERE id = ?`,
          )
          .bind(
            d.name !== undefined ? String(d.name) : current.name,
            d.enabled !== undefined ? (d.enabled ? 1 : 0) : current.enabled,
            d.minSeverity !== undefined ? String(d.minSeverity) : current.min_severity,
            d.linkDigest !== undefined ? (d.linkDigest ? 1 : 0) : current.link_digest,
            d.config !== undefined ? JSON.stringify(d.config) : current.config_json,
            'lastSuccessAt' in d ? toIso(d.lastSuccessAt as Date | null) : current.last_success_at,
            'lastError' in d ? (d.lastError as string | null) : current.last_error,
            now,
            args.where.id,
          )
          .run();
        const row = await db().prepare('SELECT * FROM notification_channels WHERE id = ?').bind(args.where.id).first<NotificationChannelRow>();
        return mapChannel(row!);
      },
      async delete(args: { where: { id: number } }) {
        await db().prepare('DELETE FROM notification_channels WHERE id = ?').bind(args.where.id).run();
      },
    },

    notificationDelivery: {
      async findMany(args: {
        where?: { userId?: number; channelId?: { in?: number[] }; key?: string | { in?: string[] } };
        take?: number;
        include?: { channel?: unknown };
      } = {}) {
        const clauses: string[] = [];
        const binds: unknown[] = [];
        if (args.where?.userId !== undefined) { clauses.push('d.user_id = ?'); binds.push(args.where.userId); }
        if (args.where?.channelId?.in) {
          if (!args.where.channelId.in.length) return [];
          clauses.push(`d.channel_id IN (${args.where.channelId.in.map(() => '?').join(', ')})`);
          binds.push(...args.where.channelId.in);
        }
        if (typeof args.where?.key === 'string') {
          clauses.push('d.key = ?');
          binds.push(args.where.key);
        } else if (args.where?.key?.in) {
          if (!args.where.key.in.length) return [];
          clauses.push(`d.key IN (${args.where.key.in.map(() => '?').join(', ')})`);
          binds.push(...args.where.key.in);
        }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const limitSql = args.take ? `LIMIT ${Number(args.take)}` : '';
        const sql = args.include?.channel
          ? `SELECT d.*, c.name AS channel_name, c.type AS channel_type
               FROM notification_deliveries d
               JOIN notification_channels c ON c.id = d.channel_id
              ${whereSql}
              ORDER BY d.updated_at DESC, d.id DESC ${limitSql}`
          : `SELECT d.* FROM notification_deliveries d ${whereSql} ORDER BY d.updated_at DESC, d.id DESC ${limitSql}`;
        const rows = await db().prepare(sql).bind(...binds).all<NotificationDeliveryRow>();
        return (rows.results ?? []).map(mapDelivery);
      },
      async upsert(args: {
        where: { channelId_key: { channelId: number; key: string } };
        create: { userId: number; channelId: number; key: string; source: string; title: string; status: string; error?: string | null };
        update: { status: string; error?: string | null; attempts?: { increment: number } };
      }) {
        const now = new Date().toISOString();
        const { channelId, key } = args.where.channelId_key;
        const existing = await db()
          .prepare('SELECT id, attempts FROM notification_deliveries WHERE channel_id = ? AND key = ?')
          .bind(channelId, key)
          .first<{ id: number; attempts: number }>();
        if (existing) {
          await db()
            .prepare('UPDATE notification_deliveries SET status = ?, error = ?, attempts = attempts + ?, updated_at = ? WHERE id = ?')
            .bind(args.update.status, args.update.error ?? null, args.update.attempts?.increment ?? 1, now, existing.id)
            .run();
        } else {
          const c = args.create;
          await db()
            .prepare(
              `INSERT INTO notification_deliveries (user_id, channel_id, key, source, title, status, error, attempts, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
            )
            .bind(c.userId, c.channelId, c.key, c.source, c.title, c.status, c.error ?? null, now, now)
            .run();
        }
      },
    },
  };

  return compat as unknown as PrismaClient;
}
