-- Connected key-vault providers (#942): OAuth grants kept per (user, provider, app),
-- unlike pasted keys, which are per (user, provider). The token JSON
-- ({access, refresh}) is sealed with the same envelope as user_api_keys; the
-- browser never sees it. expires_at (ms) is the access token's expiry.
CREATE TABLE IF NOT EXISTS app_oauth_grants (
  user_id        TEXT    NOT NULL,
  provider       TEXT    NOT NULL,
  app_id         TEXT    NOT NULL,
  key_ciphertext BLOB    NOT NULL,
  dek_wrapped    BLOB    NOT NULL,
  iv             BLOB    NOT NULL,
  expires_at     INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider, app_id)
);

-- One row per connect attempt in flight: the PKCE verifier and where to send
-- the user back. Single use, deleted at the callback; stale rows are ignored.
CREATE TABLE IF NOT EXISTS oauth_connect_states (
  state      TEXT    PRIMARY KEY,
  user_id    TEXT    NOT NULL,
  provider   TEXT    NOT NULL,
  app_id     TEXT    NOT NULL,
  verifier   TEXT    NOT NULL,
  return_to  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);
