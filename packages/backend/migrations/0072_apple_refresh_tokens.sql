-- Sign in with Apple (#952): Apple requires its tokens be revoked when the
-- account is deleted, so the refresh token from the callback is kept, sealed with
-- the same envelope as user_api_keys. Deleted with the account, after the revoke.
CREATE TABLE IF NOT EXISTS apple_refresh_tokens (
  user_id        TEXT    PRIMARY KEY,
  key_ciphertext BLOB    NOT NULL,
  dek_wrapped    BLOB    NOT NULL,
  iv             BLOB    NOT NULL,
  created_at     INTEGER NOT NULL
);
