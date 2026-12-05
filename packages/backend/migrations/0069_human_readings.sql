-- Publisher-curated public audio, not a general app-data store (ADR-006, #937).
CREATE TABLE human_reading_items (
  app_id TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL,
  language TEXT NOT NULL, text_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (app_id, key)
);
CREATE TABLE human_readings (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL, item_key TEXT NOT NULL, text_hash TEXT NOT NULL,
  user_id TEXT NOT NULL, reader TEXT NOT NULL, license TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','withdrawn')),
  object_key TEXT NOT NULL, bytes INTEGER NOT NULL, content_type TEXT NOT NULL,
  duration_ms REAL NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL,
  reviewed_at INTEGER, reviewed_by TEXT, note TEXT,
  FOREIGN KEY (app_id, item_key) REFERENCES human_reading_items(app_id,key)
);
CREATE INDEX human_readings_user ON human_readings(user_id,created_at);
CREATE INDEX human_readings_app ON human_readings(app_id,status,created_at);
CREATE UNIQUE INDEX human_readings_published ON human_readings(app_id,item_key) WHERE status='approved';
CREATE TABLE human_reading_attempts (app_id TEXT NOT NULL, user_id TEXT NOT NULL, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL, PRIMARY KEY(app_id,user_id,window_start));
