-- Owner-visible job activity. This is independent of the scheduler's mutable lease
-- and latest-attempt rows. Never store lease tokens, input text, or uploaded bytes.
CREATE TABLE generation_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT REFERENCES apps(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  problem INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  detail TEXT,
  expiry_key TEXT
);
CREATE INDEX generation_activity_app ON generation_activity(app_id, at DESC, id DESC);
CREATE INDEX generation_activity_shared ON generation_activity(subject_id, at DESC, id DESC) WHERE app_id IS NULL;
CREATE INDEX generation_activity_retention ON generation_activity(at DESC, id DESC);
CREATE UNIQUE INDEX generation_activity_expiry ON generation_activity(expiry_key) WHERE expiry_key IS NOT NULL;
CREATE INDEX generation_leases_expiry ON generation_leases(expires_at) WHERE state = 'open';
CREATE INDEX speech_clips_expiry ON speech_clips(lease_until) WHERE lease_until IS NOT NULL;

-- Existing summaries can be shown where still retained. Earlier overwritten
-- attempts and transitions cannot be reconstructed.
INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, problem, message, detail)
SELECT a.id, e.job_id, u.id, e.created_at, 'runner_report', e.reason != 'submitted', e.reason,
       json_set(e.record, '$.runner', e.runner)
FROM generation_events e JOIN apps a ON a.id = e.app_id LEFT JOIN users u ON u.id = e.user_id
WHERE e.created_at >= CAST(unixepoch('subsec') * 1000 AS INTEGER) - 1209600000
ORDER BY e.created_at;

INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, problem, message, detail)
SELECT a.id, s.job_id, u.id, coalesce(s.decided_at, s.created_at),
       CASE s.status WHEN 'pending' THEN 'uploaded' ELSE 'verification' END, s.status = 'rejected', s.status,
       json_object('submissionId', s.id, 'reason', s.reason, 'durationMs', s.duration_ms, 'bytes', s.bytes)
FROM generation_submissions s JOIN apps a ON a.id = s.app_id LEFT JOIN users u ON u.id = s.user_id
WHERE coalesce(s.decided_at, s.created_at) >= CAST(unixepoch('subsec') * 1000 AS INTEGER) - 1209600000
ORDER BY coalesce(s.decided_at, s.created_at);

CREATE TRIGGER generation_activity_claim AFTER INSERT ON generation_leases BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.created_at, 'claimed',
    json_object('leaseExpiresAt', NEW.expires_at));
END;

CREATE TRIGGER generation_activity_reclaim AFTER UPDATE OF token_hash ON generation_leases
WHEN NEW.token_hash != OLD.token_hash BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.created_at, 'claimed',
    json_object('leaseExpiresAt', NEW.expires_at));
END;

CREATE TRIGGER generation_activity_renew AFTER UPDATE OF expires_at ON generation_leases
WHEN NEW.token_hash = OLD.token_hash AND NEW.expires_at > OLD.expires_at BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, CAST(unixepoch('subsec') * 1000 AS INTEGER), 'lease_renewed',
    json_object('leaseExpiresAt', NEW.expires_at));
END;

-- When another claim releases an old lease, distinguish expired, unreported
-- work from a deliberate release. The reaper records expirations in the meantime.
CREATE TRIGGER generation_activity_release AFTER UPDATE OF state ON generation_leases
WHEN OLD.state = 'open' AND NEW.state = 'released' BEGIN
  INSERT OR IGNORE INTO generation_activity
    (app_id, subject_id, user_id, at, kind, problem, expiry_key)
  SELECT OLD.app_id, OLD.job_id, OLD.user_id,
    CASE ended_expired WHEN 1 THEN OLD.expires_at ELSE CAST(unixepoch('subsec') * 1000 AS INTEGER) END,
    CASE ended_expired WHEN 1 THEN 'lease_expired' ELSE 'lease_released' END,
    ended_expired,
    CASE ended_expired WHEN 1 THEN 'app:' || OLD.rowid || ':' || OLD.created_at END
  FROM (
    SELECT OLD.expires_at <= CAST(unixepoch('subsec') * 1000 AS INTEGER)
      AND NOT EXISTS (SELECT 1 FROM generation_events e WHERE e.job_id = OLD.job_id
        AND e.user_id = OLD.user_id AND e.created_at >= OLD.created_at) AS ended_expired
  );
END;

CREATE TRIGGER generation_activity_upload AFTER INSERT ON generation_submissions BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, message, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.created_at, 'uploaded', NEW.status,
    json_object('submissionId', NEW.id, 'bytes', NEW.bytes, 'contentType', NEW.content_type));
END;

CREATE TRIGGER generation_activity_verify_start AFTER UPDATE OF verifying_at ON generation_submissions
WHEN NEW.verifying_at IS NOT NULL AND NEW.verifying_at IS NOT OLD.verifying_at BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.verifying_at, 'verification_started',
    json_object('submissionId', NEW.id));
END;

CREATE TRIGGER generation_activity_verify_pass AFTER UPDATE OF passed ON generation_submissions
WHEN NEW.passed = 1 AND OLD.passed IS NOT 1 AND NEW.status = 'pending' BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, message, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, CAST(unixepoch('subsec') * 1000 AS INTEGER),
    'verification', 'checks passed', json_object('submissionId', NEW.id, 'durationMs', NEW.duration_ms));
END;

CREATE TRIGGER generation_activity_verification AFTER UPDATE OF status, reason ON generation_submissions
WHEN NEW.status IS NOT OLD.status OR NEW.reason IS NOT OLD.reason BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, problem, message, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id,
    coalesce(NEW.decided_at, CAST(unixepoch('subsec') * 1000 AS INTEGER)), 'verification',
    NEW.status = 'rejected', NEW.status,
    json_object('submissionId', NEW.id, 'reason', NEW.reason, 'durationMs', NEW.duration_ms));
END;

CREATE TRIGGER generation_activity_runner_insert AFTER INSERT ON generation_events BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, problem, message, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.created_at, 'runner_report', NEW.reason != 'submitted',
    NEW.reason, json_set(NEW.record, '$.runner', NEW.runner));
END;

CREATE TRIGGER generation_activity_runner_update AFTER UPDATE ON generation_events
WHEN NEW.reason IS NOT OLD.reason OR NEW.runner IS NOT OLD.runner OR NEW.record IS NOT OLD.record
  OR EXISTS (SELECT 1 FROM generation_leases l WHERE l.job_id = NEW.job_id AND l.user_id = NEW.user_id
    AND l.created_at > OLD.created_at)
BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, problem, message, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.created_at, 'runner_report', NEW.reason != 'submitted',
    NEW.reason, json_set(NEW.record, '$.runner', NEW.runner));
END;

CREATE TRIGGER generation_activity_shared_claim AFTER UPDATE OF lease_hash ON speech_clips
WHEN NEW.lease_hash IS NOT NULL AND NEW.lease_hash IS NOT OLD.lease_hash BEGIN
  INSERT OR IGNORE INTO generation_activity (subject_id, user_id, at, kind, problem, expiry_key)
  SELECT OLD.id, OLD.leased_to, OLD.lease_until, 'lease_expired', 1, 'shared:' || OLD.id || ':' || OLD.lease_until
  WHERE OLD.lease_until <= CAST(unixepoch('subsec') * 1000 AS INTEGER);

  INSERT INTO generation_activity (subject_id, user_id, at, kind, detail)
  VALUES (NEW.id, NEW.leased_to, CAST(unixepoch('subsec') * 1000 AS INTEGER), 'claimed',
    json_object('leaseExpiresAt', NEW.lease_until, 'attempt', NEW.attempts, 'runner', 'shared speech pilot'));
END;

CREATE TRIGGER generation_activity_shared_publish AFTER UPDATE OF rendition_id ON speech_clips
WHEN NEW.rendition_id IS NOT NULL AND NEW.rendition_id IS NOT OLD.rendition_id BEGIN
  INSERT INTO generation_activity (subject_id, user_id, at, kind, message, detail)
  SELECT NEW.id, r.created_by, CAST(unixepoch('subsec') * 1000 AS INTEGER), 'verification', 'published',
    json_object('renditionId', r.id, 'durationMs', r.duration_ms)
  FROM speech_renditions r WHERE r.id = NEW.rendition_id;
END;
