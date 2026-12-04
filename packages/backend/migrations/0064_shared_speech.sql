CREATE TABLE speech_clips (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  text TEXT NOT NULL,
  queued_by_app TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  leased_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  lease_hash TEXT,
  lease_until INTEGER,
  rendition_id TEXT,
  blocked_at INTEGER
);
CREATE INDEX speech_clips_created ON speech_clips(created_at);
CREATE INDEX speech_clips_app_created ON speech_clips(queued_by_app, created_at);
CREATE INDEX speech_clips_queue ON speech_clips(created_at) WHERE rendition_id IS NULL AND blocked_at IS NULL;

CREATE TABLE speech_requests (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  clip_id TEXT NOT NULL REFERENCES speech_clips(id) ON DELETE CASCADE,
  PRIMARY KEY (app_id, clip_id)
);
CREATE INDEX speech_requests_clip ON speech_requests(clip_id, app_id);

-- Tracked before the R2 write. Only the current rendition of its clip is served.
CREATE TABLE speech_renditions (
  id TEXT PRIMARY KEY,
  clip_id TEXT NOT NULL REFERENCES speech_clips(id),
  sha256 TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  withdrawn_at INTEGER,
  withdrawn_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  deleted_at INTEGER
);
CREATE INDEX speech_renditions_cleanup ON speech_renditions(created_at) WHERE deleted_at IS NULL;
