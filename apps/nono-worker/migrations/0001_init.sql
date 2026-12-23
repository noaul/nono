PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  allow_registration INTEGER NOT NULL DEFAULT 0,
  default_role TEXT NOT NULL DEFAULT 'user',
  initialized_at TEXT,
  access_policy_json TEXT NOT NULL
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
  platform_permissions_json TEXT NOT NULL DEFAULT '[]',
  group_memberships_json TEXT NOT NULL DEFAULT '[]',
  business_rules_json TEXT NOT NULL DEFAULT '{}',
  quota_overrides_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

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
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'inherited' CHECK (visibility IN ('inherited', 'private', 'public')),
  is_inbox INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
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
  description TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  search_text TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (space_id, url_normalized),
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (folder_id, user_id, space_id) REFERENCES folders(id, user_id, space_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_links_space_folder ON links(user_id, space_id, folder_id, sort_order);

-- CJK character-bigram + alphanumeric FTS5 table for Chinese & English search in D1 SQLite.
CREATE VIRTUAL TABLE IF NOT EXISTS links_fts USING fts5(
  link_id UNINDEXED,
  user_id UNINDEXED,
  space_id UNINDEXED,
  tokens,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS space_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  space_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes_json TEXT NOT NULL DEFAULT '["bookmarks:read"]',
  revoked_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (space_id, user_id) REFERENCES spaces(id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_space_tokens_user ON space_tokens(user_id, space_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  result TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
