PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  allow_registration INTEGER NOT NULL DEFAULT 0,
  default_role TEXT NOT NULL DEFAULT 'user',
  settings_json TEXT NOT NULL DEFAULT '{}',
  initialized_at TEXT,
  access_policy_json TEXT,
  login_methods_json TEXT NOT NULL DEFAULT '["password","passkey"]',
  registration_policy_json TEXT NOT NULL DEFAULT '{}',
  notification_channels_imported_at TEXT
);

CREATE TABLE IF NOT EXISTS backup_automation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  cadence TEXT NOT NULL DEFAULT 'daily',
  hour INTEGER NOT NULL DEFAULT 3,
  weekday INTEGER NOT NULL DEFAULT 0,
  retention_days INTEGER NOT NULL DEFAULT 30,
  max_backups INTEGER NOT NULL DEFAULT 7,
  last_scheduled_for TEXT,
  last_started_at TEXT,
  last_completed_at TEXT,
  last_success_at TEXT,
  last_failure_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  retention_days INTEGER NOT NULL DEFAULT 180,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  is_owner INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  membership TEXT NOT NULL DEFAULT 'standard' CHECK (membership IN ('standard', 'vip')),
  vip_expires_at TEXT,
  email_verified_at TEXT,
  platform_permissions_json TEXT NOT NULL DEFAULT '[]',
  group_memberships_json TEXT NOT NULL DEFAULT '[]',
  attributes_json TEXT NOT NULL DEFAULT '{}',
  business_rules_json TEXT NOT NULL DEFAULT '{}',
  quota_overrides_json TEXT NOT NULL DEFAULT '{}',
  llm_provider TEXT,
  llm_api_key TEXT,
  llm_model TEXT,
  llm_base_url TEXT,
  llm_reasoning_effort TEXT,
  space_ordinal_high_watermark INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  background_image TEXT,
  background_color TEXT NOT NULL DEFAULT '#000000',
  font_color TEXT NOT NULL DEFAULT '#ffffff',
  search_url_template TEXT NOT NULL DEFAULT 'https://www.google.com/search?q={query}',
  local_search_first INTEGER NOT NULL DEFAULT 1,
  guest_access_enabled INTEGER NOT NULL DEFAULT 0,
  guest_access_password_hash TEXT,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  slug TEXT NOT NULL,
  legacy_slug TEXT UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('legacy', 'private', 'public')),
  listed INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_home INTEGER NOT NULL DEFAULT 0,
  appearance_json TEXT NOT NULL DEFAULT '{}',
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (archived_at IS NULL OR (is_default = 0 AND is_home = 0)),
  UNIQUE (id, user_id),
  UNIQUE (user_id, ordinal),
  UNIQUE (user_id, slug)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spaces_one_default ON spaces(user_id) WHERE is_default = 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_spaces_one_home ON spaces(is_home) WHERE is_home = 1;

CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  parent_id INTEGER,
  name TEXT NOT NULL,
  icon TEXT,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
  password_hint TEXT,
  visibility TEXT NOT NULL DEFAULT 'inherited' CHECK (visibility IN ('inherited', 'private', 'public')),
  is_inbox INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, user_id, space_id),
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id, user_id, space_id) REFERENCES folders(id, user_id, space_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_one_inbox ON folders(space_id) WHERE is_inbox = 1;
CREATE INDEX IF NOT EXISTS idx_folders_space ON folders(user_id, space_id, parent_id, sort_order);

CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  folder_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL,
  icon TEXT,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  health_check_enabled INTEGER NOT NULL DEFAULT 1,
  health_status TEXT,
  health_status_code INTEGER,
  health_reason TEXT,
  health_final_url TEXT,
  health_checked_at TEXT,
  click_count INTEGER NOT NULL DEFAULT 0,
  last_clicked_at TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  search_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (folder_id, user_id, space_id) REFERENCES folders(id, user_id, space_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_links_space_folder ON links(user_id, space_id, folder_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_links_url ON links(user_id, space_id, url);
CREATE INDEX IF NOT EXISTS idx_links_url_norm ON links(user_id, space_id, url_normalized);
CREATE INDEX IF NOT EXISTS idx_links_health ON links(health_check_enabled, health_status, health_checked_at);

-- CJK character-bigram + alphanumeric FTS5 table for Chinese & English search in D1 SQLite.
CREATE VIRTUAL TABLE IF NOT EXISTS links_fts USING fts5(
  link_id UNINDEXED,
  user_id UNINDEXED,
  space_id UNINDEXED,
  tokens,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS folder_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  folder_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_encrypted TEXT NOT NULL,
  expires_at TEXT,
  view_count INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (folder_id, user_id, space_id) REFERENCES folders(id, user_id, space_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_folder_shares_space ON folder_shares(user_id, space_id, folder_id);

CREATE TABLE IF NOT EXISTS trash_items (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  label TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_trash_space_deleted ON trash_items(user_id, space_id, deleted_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  all_spaces INTEGER NOT NULL DEFAULT 0,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '["bookmarks:read","bookmarks:write","ai:analyze"]',
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id, space_id);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  ip_address TEXT,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS passkey_credentials (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  public_key_b64 TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT NOT NULL DEFAULT '[]',
  device_type TEXT NOT NULL,
  backed_up INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkey_credentials(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  type TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires ON webauthn_challenges(expires_at);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  suffix TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  resource TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_grants (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  all_spaces INTEGER NOT NULL DEFAULT 0,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  resource TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  challenge TEXT NOT NULL,
  code_hash TEXT UNIQUE,
  access_hash TEXT UNIQUE,
  refresh_hash TEXT UNIQUE,
  access_until TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mcp_grants_user ON mcp_grants(user_id, expires_at);

CREATE TABLE IF NOT EXISTS registration_codes (
  address_hash TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_registration_codes_expires ON registration_codes(expires_at);

CREATE TABLE IF NOT EXISTS registration_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  digest TEXT NOT NULL UNIQUE,
  email TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  resource_label TEXT,
  result TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_states (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  read_at TEXT,
  dismissed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, key)
);

CREATE TABLE IF NOT EXISTS notification_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  min_severity TEXT NOT NULL DEFAULT 'warning',
  link_digest INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  last_success_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_channels_user ON notification_channels(user_id);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INTEGER NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel_id, key)
);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_user ON notification_deliveries(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS mobile_bookmark_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  link_id INTEGER,
  outcome TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (space_id, request_id),
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mobile_bookmark_requests_created ON mobile_bookmark_requests(created_at);

CREATE TABLE IF NOT EXISTS mobile_devices (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES auth_sessions(id) ON DELETE SET NULL,
  installation_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  registration_ciphertext TEXT NOT NULL,
  registration_hash TEXT NOT NULL,
  revoke_token_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  revoked_at TEXT,
  disabled_reason TEXT,
  app_version TEXT NOT NULL,
  last_registered_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, registration_hash),
  UNIQUE (user_id, installation_id)
);
CREATE INDEX IF NOT EXISTS idx_mobile_devices_session ON mobile_devices(session_id);

CREATE TABLE IF NOT EXISTS mobile_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  event_id TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  target_path TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, source, event_id)
);
CREATE INDEX IF NOT EXISTS idx_mobile_events_user ON mobile_events(user_id, event_id);
CREATE INDEX IF NOT EXISTS idx_mobile_events_expires ON mobile_events(expires_at);

CREATE TABLE IF NOT EXISTS mobile_push_attempts (
  id TEXT PRIMARY KEY,
  event_row_id INTEGER NOT NULL REFERENCES mobile_events(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES mobile_devices(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  lease_until TEXT,
  lease_token TEXT,
  provider_message_id TEXT,
  error_code TEXT,
  accepted_at TEXT,
  opened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (event_row_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_mobile_push_attempts_due ON mobile_push_attempts(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_mobile_push_attempts_user ON mobile_push_attempts(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS backup_jobs (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  result_json TEXT,
  error TEXT,
  artifact_key TEXT,
  artifact_filename TEXT,
  artifact_content_type TEXT,
  artifact_size INTEGER
);
CREATE INDEX IF NOT EXISTS idx_backup_jobs_user ON backup_jobs(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_backup_jobs_req ON backup_jobs(user_id, request_id);
