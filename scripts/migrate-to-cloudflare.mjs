#!/usr/bin/env node
/**
 * Migrates a NoNo Docker / PostgreSQL 18 + NoDesk content volume deployment (e.g. nc48)
 * into Cloudflare D1 SQL (`d1-import.sql`), portable D1 snapshot JSON (`d1-snapshot.json`),
 * R2 NoDesk asset upload bundle, and a reconciliation manifest (`reconciliation-manifest.json`).
 *
 * Usage:
 *   # Export from PostgreSQL + local NoDesk content directory:
 *   node scripts/migrate-to-cloudflare.mjs \
 *     --database-url "postgresql://..." \
 *     --nodesk-dir "/path/to/nodesk_content" \
 *     --out-dir "./cf-migration-bundle"
 *
 *   # Or convert an already-dumped JSON export offline:
 *   node scripts/migrate-to-cloudflare.mjs \
 *     --input-json "./pg-export.json" \
 *     --nodesk-dir "./apps/nodesk" \
 *     --out-dir "./cf-migration-bundle"
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const APP_LIST_PATH = /^src\/app\/(about|friends|pictures|projects|share|snippets)\/list\.json$/;
const CONFIG_PATH = /^src\/config\/(site-content|card-styles)\.json$/;
const IMAGE_PATH = /^public\/images\/(art|background|friends|pictures|project|share|social-buttons)\/[^/]+\.(avif|gif|jpe?g|png|svg|webp)$/i;
const ROOT_IMAGE_PATH = /^public\/(favicon\.png|images\/avatar(?:-[a-f0-9]{64})?\.(avif|gif|jpe?g|png|webp))$/i;

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const ASCII_TOKEN_RE = /[a-z0-9]+/gi;

export function tokenizeForCjkFts(text) {
  const input = String(text || '').toLowerCase().normalize('NFKC');
  const tokens = [];
  const asciiMatches = input.match(ASCII_TOKEN_RE);
  if (asciiMatches) tokens.push(...asciiMatches);
  let cjkRun = [];
  const flushRun = () => {
    for (let i = 0; i < cjkRun.length; i += 1) {
      tokens.push(cjkRun[i]);
      if (i + 1 < cjkRun.length) tokens.push(cjkRun[i] + cjkRun[i + 1]);
    }
    cjkRun = [];
  };
  for (const ch of input) {
    if (CJK_CHAR_RE.test(ch)) cjkRun.push(ch);
    else flushRun();
  }
  flushRun();
  return tokens.join(' ');
}

export function buildSearchText({ name, url, description, tags }) {
  return [name, url, description ?? '', ...(Array.isArray(tags) ? tags : [])]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Date) return `'${val.toISOString().replace(/'/g, "''")}'`;
  const str = typeof val === 'string' ? val : JSON.stringify(val);
  return `'${str.replace(/'/g, "''")}'`;
}

function iso(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toISOString();
}

function jsonText(val, fallback) {
  if (val === undefined || val === null) return JSON.stringify(fallback);
  if (typeof val === 'string') return val;
  return JSON.stringify(val);
}

function sortFoldersTopologically(folders) {
  const remaining = new Map(folders.map((f) => [Number(f.id), f]));
  const ordered = [];
  while (remaining.size) {
    let progressed = false;
    for (const [id, f] of remaining) {
      const parentId = f.parentId ?? f.parent_id ?? null;
      if (parentId === null || !remaining.has(Number(parentId))) {
        ordered.push(f);
        remaining.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      // Break any unexpected cycle gracefully by appending remaining rows.
      for (const f of remaining.values()) ordered.push(f);
      break;
    }
  }
  return ordered;
}

/**
 * Converts a normalized PostgreSQL/Prisma export object into D1 table rows + idempotent SQL + reconciliation stats.
 */
export function convertPostgresExportToD1(pgData, { includeSessions = false } = {}) {
  const exportedAt = new Date().toISOString();
  const folderOwnerMap = new Map();
  for (const f of pgData.folders ?? []) {
    folderOwnerMap.set(Number(f.id), {
      userId: Number(f.userId ?? f.user_id),
      spaceId: Number(f.spaceId ?? f.space_id),
    });
  }
  const migratedSessionIds = new Set(includeSessions ? (pgData.authSessions ?? []).map((s) => String(s.id)) : []);

  const tables = {
    app_config: (pgData.appConfigs ?? []).map((r) => ({
      id: 1,
      allow_registration: r.allowRegistration ?? r.allow_registration ? 1 : 0,
      default_role: r.defaultRole ?? r.default_role ?? 'user',
      settings_json: jsonText(r.settings ?? r.settings_json, {}),
      initialized_at: iso(r.initializedAt ?? r.initialized_at),
      access_policy_json: r.accessPolicy != null || r.access_policy_json != null
        ? jsonText(r.accessPolicy ?? r.access_policy_json, null)
        : null,
      login_methods_json: jsonText(r.loginMethods ?? r.login_methods_json, ['password', 'passkey']),
      registration_policy_json: jsonText(r.registrationPolicy ?? r.registration_policy_json, {}),
      notification_channels_imported_at: iso(r.notificationChannelsImportedAt ?? r.notification_channels_imported_at),
    })),

    backup_automation: (pgData.backupAutomations ?? []).map((r) => ({
      id: 1,
      enabled: r.enabled ? 1 : 0,
      cadence: r.cadence ?? 'daily',
      hour: Number(r.hour ?? 3),
      weekday: Number(r.weekday ?? 0),
      retention_days: Number(r.retentionDays ?? r.retention_days ?? 30),
      max_backups: Number(r.maxBackups ?? r.max_backups ?? 7),
      last_scheduled_for: r.lastScheduledFor ?? r.last_scheduled_for ?? null,
      last_started_at: iso(r.lastStartedAt ?? r.last_started_at),
      last_completed_at: iso(r.lastCompletedAt ?? r.last_completed_at),
      last_success_at: iso(r.lastSuccessAt ?? r.last_success_at),
      last_failure_at: iso(r.lastFailureAt ?? r.last_failure_at),
      last_error: r.lastError ?? r.last_error ?? null,
      created_at: iso(r.createdAt ?? r.created_at) ?? new Date().toISOString(),
      updated_at: iso(r.updatedAt ?? r.updated_at) ?? new Date().toISOString(),
    })),

    audit_config: (pgData.auditConfigs ?? []).map((r) => ({
      id: 1,
      retention_days: Number(r.retentionDays ?? r.retention_days ?? 180),
      created_at: iso(r.createdAt ?? r.created_at) ?? new Date().toISOString(),
      updated_at: iso(r.updatedAt ?? r.updated_at) ?? new Date().toISOString(),
    })),

    users: (pgData.users ?? []).map((u) => ({
      id: Number(u.id),
      username: String(u.username),
      email: String(u.email),
      display_name: String(u.displayName ?? u.display_name ?? u.username),
      password_hash: String(u.passwordHash ?? u.password_hash ?? ''),
      role: u.role === 'admin' ? 'admin' : 'user',
      is_owner: u.isOwner ?? u.is_owner ? 1 : 0,
      status: u.status === 'disabled' ? 'disabled' : 'active',
      membership: u.membership === 'vip' ? 'vip' : 'standard',
      vip_expires_at: iso(u.vipExpiresAt ?? u.vip_expires_at),
      email_verified_at: iso(u.emailVerifiedAt ?? u.email_verified_at),
      platform_permissions_json: jsonText(u.platformPermissions ?? u.platform_permissions_json, []),
      group_memberships_json: jsonText(u.groupMemberships ?? u.group_memberships_json, []),
      attributes_json: jsonText(u.attributes ?? u.attributes_json, {}),
      business_rules_json: jsonText(u.businessRules ?? u.business_rules_json, {}),
      quota_overrides_json: jsonText(u.quotaOverrides ?? u.quota_overrides_json, {}),
      llm_provider: u.llmProvider ?? u.llm_provider ?? null,
      llm_api_key: u.llmApiKey ?? u.llm_api_key ?? null,
      llm_model: u.llmModel ?? u.llm_model ?? null,
      llm_base_url: u.llmBaseUrl ?? u.llm_base_url ?? null,
      llm_reasoning_effort: u.llmReasoningEffort ?? u.llm_reasoning_effort ?? null,
      space_ordinal_high_watermark: Number(u.spaceOrdinalHighWatermark ?? u.space_ordinal_high_watermark ?? 1),
      created_at: iso(u.createdAt ?? u.created_at) ?? new Date().toISOString(),
      updated_at: iso(u.updatedAt ?? u.updated_at) ?? new Date().toISOString(),
    })),

    sites: (pgData.sites ?? []).map((s) => ({
      id: Number(s.id),
      user_id: Number(s.userId ?? s.user_id),
      name: String(s.name),
      description: String(s.description ?? ''),
      slug: String(s.slug),
      background_image: s.backgroundImage ?? s.background_image ?? null,
      background_color: String(s.backgroundColor ?? s.background_color ?? '#000000'),
      font_color: String(s.fontColor ?? s.font_color ?? '#ffffff'),
      search_url_template: String(s.searchUrlTemplate ?? s.search_url_template ?? 'https://www.google.com/search?q={query}'),
      local_search_first: s.localSearchFirst ?? s.local_search_first ?? true ? 1 : 0,
      guest_access_enabled: s.guestAccessEnabled ?? s.guest_access_enabled ? 1 : 0,
      guest_access_password_hash: s.guestAccessPasswordHash ?? s.guest_access_password_hash ?? null,
      settings_json: jsonText(s.settings ?? s.settings_json, {}),
      created_at: iso(s.createdAt ?? s.created_at) ?? new Date().toISOString(),
      updated_at: iso(s.updatedAt ?? s.updated_at) ?? new Date().toISOString(),
    })),

    spaces: (pgData.spaces ?? []).map((sp) => ({
      id: Number(sp.id),
      user_id: Number(sp.userId ?? sp.user_id),
      ordinal: Number(sp.ordinal),
      slug: String(sp.slug),
      legacy_slug: sp.legacySlug ?? sp.legacy_slug ?? null,
      name: String(sp.name),
      visibility: sp.visibility ?? 'private',
      listed: sp.listed ? 1 : 0,
      is_default: sp.isDefault ?? sp.is_default ? 1 : 0,
      is_home: sp.isHome ?? sp.is_home ? 1 : 0,
      appearance_json: jsonText(sp.appearance ?? sp.appearance_json, {}),
      archived_at: iso(sp.archivedAt ?? sp.archived_at),
      created_at: iso(sp.createdAt ?? sp.created_at) ?? new Date().toISOString(),
      updated_at: iso(sp.updatedAt ?? sp.updated_at) ?? new Date().toISOString(),
    })),

    folders: sortFoldersTopologically(pgData.folders ?? []).map((f) => ({
      id: Number(f.id),
      user_id: Number(f.userId ?? f.user_id),
      space_id: Number(f.spaceId ?? f.space_id),
      parent_id: f.parentId != null ? Number(f.parentId) : (f.parent_id != null ? Number(f.parent_id) : null),
      name: String(f.name),
      icon: f.icon ?? null,
      description: f.description ?? null,
      sort_order: Number(f.sortOrder ?? f.sort_order ?? 0),
      password_hash: f.passwordHash ?? f.password_hash ?? null,
      password_hint: f.passwordHint ?? f.password_hint ?? null,
      visibility: f.visibility ?? 'inherited',
      is_inbox: f.isInbox ?? f.is_inbox ? 1 : 0,
      created_at: iso(f.createdAt ?? f.created_at) ?? new Date().toISOString(),
      updated_at: iso(f.updatedAt ?? f.updated_at) ?? new Date().toISOString(),
    })),

    links: (pgData.links ?? []).map((l) => {
      const owner = folderOwnerMap.get(Number(l.folderId ?? l.folder_id));
      const userId = Number(l.userId ?? l.user_id ?? owner?.userId);
      const spaceId = Number(l.spaceId ?? l.space_id ?? owner?.spaceId);
      const tags = Array.isArray(l.tags) ? l.tags : JSON.parse(String(l.tags_json || '[]'));
      const url = String(l.url);
      const name = String(l.name);
      const description = l.description ?? null;
      return {
        id: Number(l.id),
        user_id: userId,
        space_id: spaceId,
        folder_id: Number(l.folderId ?? l.folder_id),
        name,
        url,
        url_normalized: url.toLowerCase(),
        icon: l.icon ?? null,
        description,
        sort_order: Number(l.sortOrder ?? l.sort_order ?? 0),
        health_check_enabled: l.healthCheckEnabled ?? l.health_check_enabled ?? true ? 1 : 0,
        health_status: l.healthStatus ?? l.health_status ?? null,
        health_status_code: l.healthStatusCode != null ? Number(l.healthStatusCode) : (l.health_status_code != null ? Number(l.health_status_code) : null),
        health_reason: l.healthReason ?? l.health_reason ?? null,
        health_final_url: l.healthFinalUrl ?? l.health_final_url ?? null,
        health_checked_at: iso(l.healthCheckedAt ?? l.health_checked_at),
        click_count: Number(l.clickCount ?? l.click_count ?? 0),
        last_clicked_at: iso(l.lastClickedAt ?? l.last_clicked_at),
        tags_json: JSON.stringify(tags),
        search_text: buildSearchText({ name, url, description, tags }),
        created_at: iso(l.createdAt ?? l.created_at) ?? new Date().toISOString(),
        updated_at: iso(l.updatedAt ?? l.updated_at) ?? new Date().toISOString(),
      };
    }),

    folder_shares: (pgData.folderShares ?? []).map((sh) => ({
      id: Number(sh.id),
      user_id: Number(sh.userId ?? sh.user_id),
      space_id: Number(sh.spaceId ?? sh.space_id),
      folder_id: Number(sh.folderId ?? sh.folder_id),
      token_hash: String(sh.tokenHash ?? sh.token_hash),
      token_encrypted: String(sh.tokenEncrypted ?? sh.token_encrypted),
      expires_at: iso(sh.expiresAt ?? sh.expires_at),
      view_count: Number(sh.viewCount ?? sh.view_count ?? 0),
      last_viewed_at: iso(sh.lastViewedAt ?? sh.last_viewed_at),
      created_at: iso(sh.createdAt ?? sh.created_at) ?? new Date().toISOString(),
    })),

    trash_items: (pgData.trashItems ?? []).map((t) => ({
      id: String(t.id),
      user_id: Number(t.userId ?? t.user_id),
      space_id: Number(t.spaceId ?? t.space_id),
      kind: String(t.kind),
      entity_id: Number(t.entityId ?? t.entity_id),
      label: String(t.label),
      payload_json: jsonText(t.payload ?? t.payload_json, {}),
      deleted_at: iso(t.deletedAt ?? t.deleted_at) ?? new Date().toISOString(),
    })),

    api_tokens: (pgData.apiTokens ?? []).map((t) => ({
      id: Number(t.id),
      user_id: Number(t.userId ?? t.user_id),
      space_id: Number(t.spaceId ?? t.space_id),
      all_spaces: t.allSpaces ?? t.all_spaces ? 1 : 0,
      token_hash: String(t.tokenHash ?? t.token ?? t.token_hash),
      token_prefix: String(t.tokenPrefix ?? t.token_prefix),
      name: String(t.name),
      scopes_json: jsonText(t.scopes ?? t.scopes_json, ['bookmarks:read', 'bookmarks:write', 'ai:analyze']),
      expires_at: iso(t.expiresAt ?? t.expires_at),
      last_used_at: iso(t.lastUsedAt ?? t.last_used_at),
      created_at: iso(t.createdAt ?? t.created_at) ?? new Date().toISOString(),
    })),

    passkey_credentials: (pgData.passkeys ?? []).map((p) => ({
      id: String(p.id),
      user_id: Number(p.userId ?? p.user_id),
      name: String(p.name),
      public_key_b64: Buffer.isBuffer(p.publicKey)
        ? p.publicKey.toString('base64')
        : p.publicKey instanceof Uint8Array
          ? Buffer.from(p.publicKey).toString('base64')
          : String(p.public_key_b64 ?? p.publicKey ?? ''),
      counter: Number(p.counter ?? 0),
      transports_json: jsonText(p.transports ?? p.transports_json, []),
      device_type: String(p.deviceType ?? p.device_type ?? 'singleDevice'),
      backed_up: p.backedUp ?? p.backed_up ? 1 : 0,
      last_used_at: iso(p.lastUsedAt ?? p.last_used_at),
      created_at: iso(p.createdAt ?? p.created_at) ?? new Date().toISOString(),
    })),

    mcp_tokens: (pgData.mcpTokens ?? []).map((t) => ({
      id: String(t.id),
      user_id: Number(t.userId ?? t.user_id),
      name: String(t.name),
      token_hash: String(t.tokenHash ?? t.token_hash),
      suffix: String(t.suffix),
      scopes_json: jsonText(t.scopes ?? t.scopes_json, []),
      resource: String(t.resource),
      expires_at: iso(t.expiresAt ?? t.expires_at),
      last_used_at: iso(t.lastUsedAt ?? t.last_used_at),
      created_at: iso(t.createdAt ?? t.created_at) ?? new Date().toISOString(),
    })),

    mcp_grants: (pgData.mcpGrants ?? []).map((g) => ({
      id: String(g.id),
      user_id: Number(g.userId ?? g.user_id),
      space_id: Number(g.spaceId ?? g.space_id),
      all_spaces: g.allSpaces ?? g.all_spaces ? 1 : 0,
      client_id: String(g.clientId ?? g.client_id),
      redirect_uri: String(g.redirectUri ?? g.redirect_uri),
      resource: String(g.resource),
      scopes_json: jsonText(g.scopes ?? g.scopes_json, []),
      challenge: String(g.challenge),
      code_hash: g.codeHash ?? g.code_hash ?? null,
      access_hash: g.accessHash ?? g.access_hash ?? null,
      refresh_hash: g.refreshHash ?? g.refresh_hash ?? null,
      access_until: iso(g.accessUntil ?? g.access_until),
      expires_at: iso(g.expiresAt ?? g.expires_at) ?? new Date().toISOString(),
      created_at: iso(g.createdAt ?? g.created_at) ?? new Date().toISOString(),
    })),

    registration_invites: (pgData.registrationInvites ?? []).map((inv) => ({
      id: Number(inv.id),
      digest: String(inv.digest),
      email: inv.email ?? null,
      created_at: iso(inv.createdAt ?? inv.created_at) ?? exportedAt,
      expires_at: iso(inv.expiresAt ?? inv.expires_at) ?? exportedAt,
      used_at: iso(inv.usedAt ?? inv.used_at),
      revoked_at: iso(inv.revokedAt ?? inv.revoked_at),
    })),

    audit_logs: (pgData.auditLogs ?? []).map((a) => ({
      id: Number(a.id),
      actor_user_id: a.actorUserId != null ? Number(a.actorUserId) : (a.actor_user_id != null ? Number(a.actor_user_id) : null),
      actor_username: String(a.actorUsername ?? a.actor_username ?? ''),
      actor_role: String(a.actorRole ?? a.actor_role ?? 'user'),
      action: String(a.action ?? ''),
      resource_type: String(a.resourceType ?? a.resource_type ?? ''),
      resource_id: a.resourceId ?? a.resource_id ?? null,
      resource_label: a.resourceLabel ?? a.resource_label ?? null,
      result: String(a.result ?? 'success'),
      status_code: Number(a.statusCode ?? a.status_code ?? 200),
      ip_address: a.ipAddress ?? a.ip_address ?? null,
      user_agent: a.userAgent ?? a.user_agent ?? null,
      details_json: jsonText(a.details ?? a.details_json, {}),
      created_at: iso(a.createdAt ?? a.created_at) ?? exportedAt,
    })),

    notification_states: (pgData.notificationStates ?? []).map((ns) => ({
      id: Number(ns.id),
      user_id: Number(ns.userId ?? ns.user_id),
      key: String(ns.key),
      read_at: iso(ns.readAt ?? ns.read_at),
      dismissed_at: iso(ns.dismissedAt ?? ns.dismissed_at),
      created_at: iso(ns.createdAt ?? ns.created_at) ?? exportedAt,
      updated_at: iso(ns.updatedAt ?? ns.updated_at) ?? exportedAt,
    })),

    notification_channels: (pgData.notificationChannels ?? []).map((ch) => ({
      id: Number(ch.id),
      user_id: Number(ch.userId ?? ch.user_id),
      type: String(ch.type),
      name: String(ch.name),
      enabled: ch.enabled ? 1 : 0,
      min_severity: String(ch.minSeverity ?? ch.min_severity ?? 'warning'),
      link_digest: ch.linkDigest ?? ch.link_digest ? 1 : 0,
      config_json: jsonText(ch.config ?? ch.config_json, {}),
      last_success_at: iso(ch.lastSuccessAt ?? ch.last_success_at),
      last_error: ch.lastError ?? ch.last_error ?? null,
      created_at: iso(ch.createdAt ?? ch.created_at) ?? exportedAt,
      updated_at: iso(ch.updatedAt ?? ch.updated_at) ?? exportedAt,
    })),

    notification_deliveries: (pgData.notificationDeliveries ?? []).map((d) => ({
      id: Number(d.id),
      user_id: Number(d.userId ?? d.user_id),
      channel_id: Number(d.channelId ?? d.channel_id),
      key: String(d.key),
      source: String(d.source),
      title: String(d.title),
      status: String(d.status),
      error: d.error ?? null,
      attempts: Number(d.attempts ?? 1),
      created_at: iso(d.createdAt ?? d.created_at) ?? exportedAt,
      updated_at: iso(d.updatedAt ?? d.updated_at) ?? exportedAt,
    })),

    mobile_bookmark_requests: (pgData.mobileBookmarkRequests ?? []).map((r) => ({
      id: Number(r.id),
      user_id: Number(r.userId ?? r.user_id),
      space_id: Number(r.spaceId ?? r.space_id),
      request_id: String(r.requestId ?? r.request_id),
      content_hash: String(r.contentHash ?? r.content_hash),
      link_id: r.linkId != null ? Number(r.linkId) : (r.link_id != null ? Number(r.link_id) : null),
      outcome: String(r.outcome ?? 'created'),
      created_at: iso(r.createdAt ?? r.created_at) ?? exportedAt,
    })),

    ...(includeSessions
      ? {
          auth_sessions: (pgData.authSessions ?? []).map((s) => ({
            id: String(s.id),
            user_id: Number(s.userId ?? s.user_id),
            token_hash: String(s.tokenHash ?? s.token_hash),
            user_agent: s.userAgent ?? s.user_agent ?? null,
            ip_address: s.ipAddress ?? s.ip_address ?? null,
            last_seen_at: iso(s.lastSeenAt ?? s.last_seen_at) ?? exportedAt,
            expires_at: iso(s.expiresAt ?? s.expires_at) ?? exportedAt,
            created_at: iso(s.createdAt ?? s.created_at) ?? exportedAt,
          })),
        }
      : {}),

    // Mirror `DISABLE_RESTORED_MOBILE_DEVICES_SQL`: migrated phone bindings come back disabled until re-registered.
    mobile_devices: (pgData.mobileDevices ?? []).map((d) => {
      const rawSessionId = d.sessionId ?? d.session_id ?? null;
      const sessionId = rawSessionId && migratedSessionIds.has(String(rawSessionId)) ? String(rawSessionId) : null;
      const wasEnabled = Boolean(d.enabled);
      return {
        id: String(d.id),
        user_id: Number(d.userId ?? d.user_id),
        session_id: sessionId,
        installation_id: String(d.installationId ?? d.installation_id),
        provider: String(d.provider),
        registration_ciphertext: String(d.registrationCiphertext ?? d.registration_ciphertext),
        registration_hash: String(d.registrationHash ?? d.registration_hash),
        revoke_token_hash: String(d.revokeTokenHash ?? d.revoke_token_hash),
        enabled: 0,
        revoked_at: iso(d.revokedAt ?? d.revoked_at),
        disabled_reason: wasEnabled ? 'restored' : (d.disabledReason ?? d.disabled_reason ?? null),
        app_version: String(d.appVersion ?? d.app_version ?? ''),
        last_registered_at: iso(d.lastRegisteredAt ?? d.last_registered_at) ?? exportedAt,
        created_at: iso(d.createdAt ?? d.created_at) ?? exportedAt,
        updated_at: exportedAt,
      };
    }),

    mobile_events: (pgData.mobileEvents ?? []).map((e) => {
      const rawExpires = iso(e.expiresAt ?? e.expires_at) ?? exportedAt;
      return {
        id: Number(e.id),
        user_id: Number(e.userId ?? e.user_id),
        source: String(e.source),
        event_id: String(e.eventId ?? e.event_id),
        severity: String(e.severity),
        title: String(e.title ?? ''),
        target_path: String(e.targetPath ?? e.target_path ?? '/'),
        occurred_at: iso(e.occurredAt ?? e.occurred_at) ?? exportedAt,
        expires_at: rawExpires < exportedAt ? rawExpires : exportedAt,
        created_at: iso(e.createdAt ?? e.created_at) ?? exportedAt,
      };
    }),

    mobile_push_attempts: (pgData.mobilePushAttempts ?? []).map((a) => {
      const rawStatus = String(a.status ?? 'canceled');
      const inFlight = rawStatus === 'pending' || rawStatus === 'sending';
      return {
        id: String(a.id),
        event_row_id: Number(a.eventRowId ?? a.event_row_id),
        device_id: String(a.deviceId ?? a.device_id),
        user_id: Number(a.userId ?? a.user_id),
        status: inFlight ? 'canceled' : rawStatus,
        attempts: Number(a.attempts ?? 0),
        next_attempt_at: iso(a.nextAttemptAt ?? a.next_attempt_at) ?? exportedAt,
        lease_until: inFlight ? null : iso(a.leaseUntil ?? a.lease_until),
        lease_token: inFlight ? null : (a.leaseToken ?? a.lease_token ?? null),
        provider_message_id: a.providerMessageId ?? a.provider_message_id ?? null,
        error_code: inFlight ? 'restored' : (a.errorCode ?? a.error_code ?? null),
        accepted_at: iso(a.acceptedAt ?? a.accepted_at),
        opened_at: iso(a.openedAt ?? a.opened_at),
        created_at: iso(a.createdAt ?? a.created_at) ?? exportedAt,
        updated_at: inFlight ? exportedAt : (iso(a.updatedAt ?? a.updated_at) ?? exportedAt),
      };
    }),
  };

  // Generate FK-safe idempotent D1 SQL statements (works with foreign_keys = ON without REPLACE cascade hazards).
  const sqlLines = [
    '-- Generated by scripts/migrate-to-cloudflare.mjs',
    `-- Exported at ${exportedAt}`,
    'DELETE FROM links_fts;',
  ];

  for (const [tableName, rows] of Object.entries(tables)) {
    for (const row of rows) {
      const cols = Object.keys(row);
      const vals = cols.map((c) => sqlLiteral(row[c]));
      const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`);
      const conflictClause = updates.length ? `ON CONFLICT(id) DO UPDATE SET ${updates.join(', ')}` : 'ON CONFLICT(id) DO NOTHING';
      sqlLines.push(`INSERT INTO ${tableName} (${cols.join(', ')}) VALUES (${vals.join(', ')}) ${conflictClause};`);
    }
  }

  // Rebuild CJK bigram FTS5 index deterministically for every migrated link.
  for (const link of tables.links) {
    const tokens = tokenizeForCjkFts(link.search_text);
    sqlLines.push(
      `INSERT INTO links_fts (link_id, user_id, space_id, tokens) VALUES (${sqlLiteral(link.id)}, ${sqlLiteral(link.user_id)}, ${sqlLiteral(link.space_id)}, ${sqlLiteral(tokens)});`,
    );
  }

  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
  const linkDigest = createHash('sha256')
    .update(JSON.stringify(tables.links.map((l) => [l.id, l.user_id, l.space_id, l.folder_id, l.url, l.name, l.tags_json]).sort((a, b) => a[0] - b[0])))
    .digest('hex');

  return {
    tables,
    sql: sqlLines.join('\n') + '\n',
    snapshot: {
      kind: 'nono.d1-snapshot',
      version: 1,
      exportedAt: new Date().toISOString(),
      tables,
    },
    reconciliation: {
      counts,
      ftsCount: tables.links.length,
      linksSha256: linkDigest,
    },
  };
}

export function collectNodeskFiles(nodeskDir) {
  const root = path.resolve(nodeskDir);
  const files = [];
  function walk(dir, relPrefix) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && (APP_LIST_PATH.test(rel) || CONFIG_PATH.test(rel) || IMAGE_PATH.test(rel) || ROOT_IMAGE_PATH.test(rel))) {
        const body = fs.readFileSync(full);
        files.push({
          logicalPath: rel,
          r2Key: `nodesk/${rel}`,
          size: body.length,
          sha256: createHash('sha256').update(body).digest('hex'),
          body,
        });
      }
    }
  }
  walk(root, '');
  return files.sort((a, b) => a.logicalPath.localeCompare(b.logicalPath));
}

async function readFromPostgres(databaseUrl) {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const q = async (table) => {
      const res = await client.query(`SELECT * FROM "${table}"`);
      return res.rows;
    };
    return {
      appConfigs: await q('AppConfig'),
      backupAutomations: await q('BackupAutomation'),
      auditConfigs: await q('AuditConfig'),
      users: await q('User'),
      sites: await q('Site'),
      spaces: await q('Space'),
      folders: await q('Folder'),
      links: await q('Link'),
      folderShares: await q('FolderShare'),
      trashItems: await q('TrashItem'),
      apiTokens: await q('ApiToken'),
      passkeys: await q('PasskeyCredential'),
      mcpTokens: await q('McpToken'),
      mcpGrants: await q('McpGrant'),
      registrationInvites: await q('RegistrationInvite'),
      auditLogs: await q('AuditLog'),
      notificationStates: await q('NotificationState'),
      notificationChannels: await q('NotificationChannel'),
      notificationDeliveries: await q('NotificationDelivery'),
      mobileBookmarkRequests: await q('MobileBookmarkRequest'),
      mobileDevices: await q('MobileDevice'),
      mobileEvents: await q('MobileEvent'),
      mobilePushAttempts: await q('MobilePushAttempt'),
      authSessions: await q('AuthSession'),
    };
  } finally {
    await client.end();
  }
}

export async function reconcileD1Database(db, expectedReconciliation) {
  const mismatches = [];
  for (const [table, expectedCount] of Object.entries(expectedReconciliation.counts)) {
    const row = await db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).first();
    const actualCount = Number(row?.c ?? 0);
    if (actualCount !== expectedCount) {
      mismatches.push({ table, expectedCount, actualCount });
    }
  }
  const ftsRow = await db.prepare('SELECT COUNT(*) AS c FROM links_fts').first();
  if (Number(ftsRow?.c ?? 0) !== expectedReconciliation.ftsCount) {
    mismatches.push({ table: 'links_fts', expectedCount: expectedReconciliation.ftsCount, actualCount: Number(ftsRow?.c ?? 0) });
  }
  const linksRes = await db.prepare('SELECT id, user_id, space_id, folder_id, url, name, tags_json FROM links ORDER BY id ASC').all();
  const actualSha = createHash('sha256')
    .update(JSON.stringify((linksRes.results ?? []).map((l) => [l.id, l.user_id, l.space_id, l.folder_id, l.url, l.name, l.tags_json])))
    .digest('hex');
  if (actualSha !== expectedReconciliation.linksSha256) {
    mismatches.push({ table: 'links(sha256)', expectedCount: expectedReconciliation.linksSha256, actualCount: actualSha });
  }
  return { ok: mismatches.length === 0, mismatches };
}

function parseArgs(argv) {
  const opts = { outDir: './cloudflare-migration-out', bucket: 'nono-nodesk', includeSessions: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--database-url') opts.databaseUrl = argv[++i];
    else if (arg === '--input-json') opts.inputJson = argv[++i];
    else if (arg === '--nodesk-dir') opts.nodeskDir = argv[++i];
    else if (arg === '--out-dir') opts.outDir = argv[++i];
    else if (arg === '--r2-bucket') opts.bucket = argv[++i];
    else if (arg === '--include-sessions') opts.includeSessions = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.databaseUrl && !opts.inputJson) {
    console.error('Provide --database-url <pg-url> or --input-json <export.json>');
    process.exit(1);
  }
  const pgData = opts.databaseUrl
    ? await readFromPostgres(opts.databaseUrl)
    : JSON.parse(fs.readFileSync(opts.inputJson, 'utf8'));

  const converted = convertPostgresExportToD1(pgData, { includeSessions: opts.includeSessions });
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'd1-import.sql'), converted.sql, 'utf8');
  fs.writeFileSync(path.join(outDir, 'd1-snapshot.json'), JSON.stringify(converted.snapshot, null, 2), 'utf8');

  const nodeskManifest = [];
  if (opts.nodeskDir) {
    const files = collectNodeskFiles(opts.nodeskDir);
    const r2Dir = path.join(outDir, 'r2-nodesk');
    const uploadCmds = ['#!/usr/bin/env bash', 'set -euo pipefail', `BUCKET="\${1:-${opts.bucket}}"`];
    for (const f of files) {
      const target = path.join(r2Dir, f.logicalPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.body);
      nodeskManifest.push({ logicalPath: f.logicalPath, r2Key: f.r2Key, size: f.size, sha256: f.sha256 });
      uploadCmds.push(`wrangler r2 object put "$BUCKET/${f.r2Key}" --file "${path.join('r2-nodesk', f.logicalPath)}" --remote`);
    }
    fs.writeFileSync(path.join(outDir, 'upload-r2.sh'), uploadCmds.join('\n') + '\n', { mode: 0o755 });
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    d1: converted.reconciliation,
    nodesk: { count: nodeskManifest.length, files: nodeskManifest },
  };
  fs.writeFileSync(path.join(outDir, 'reconciliation-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`Cloudflare migration bundle written to ${outDir}`);
  console.log(`  Users: ${converted.reconciliation.counts.users}, Spaces: ${converted.reconciliation.counts.spaces}, Folders: ${converted.reconciliation.counts.folders}, Links: ${converted.reconciliation.counts.links}`);
  console.log(`  NoDesk files staged for R2: ${nodeskManifest.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
