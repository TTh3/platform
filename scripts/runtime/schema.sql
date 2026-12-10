-- Separate disposable canary database. No production data or schema changes.
CREATE TABLE users (
  id TEXT PRIMARY KEY, github_login TEXT, avatar_url TEXT, display_name TEXT,
  email TEXT, date_of_birth TEXT, sessions_valid_after INTEGER
);
INSERT INTO users(id, github_login) VALUES ('gh:963', 'runtime-canary'), ('gh:964', 'isolated-canary');
CREATE TABLE apps (id TEXT PRIMARY KEY, store TEXT);
INSERT INTO apps VALUES ('e2e', 'apps');
CREATE TABLE auth_codes (
  code_hash TEXT PRIMARY KEY, session TEXT NOT NULL, app_id TEXT NOT NULL,
  code_challenge TEXT NOT NULL, expires_at INTEGER NOT NULL
);
