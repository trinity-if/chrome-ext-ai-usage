CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT, plan TEXT DEFAULT 'free',
  credits INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
  token_hash TEXT NOT NULL, revoked_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS strings (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, key TEXT NOT NULL,
  value TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(user_id, key)
);
CREATE TABLE IF NOT EXISTS usage_records (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT,
  used_percent REAL, remaining_percent REAL, reset_at TEXT,
  recorded_at TEXT DEFAULT (datetime('now'))
);
