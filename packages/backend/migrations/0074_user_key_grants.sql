-- #504: user-owned provider keys need explicit permission per app. No keys are copied.
-- Deleting a key revokes its app grants; replacing the value preserves that provider's permissions.
CREATE TABLE user_key_grants (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider, app_id),
  FOREIGN KEY (user_id, provider) REFERENCES user_api_keys(user_id, provider) ON DELETE CASCADE
);
CREATE INDEX user_key_grants_app ON user_key_grants(app_id);
