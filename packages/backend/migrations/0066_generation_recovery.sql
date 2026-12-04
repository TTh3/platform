-- A crash can leave unused copies in the permanent prefix. Record a copy before
-- touching R2, and keep that record until publication or the staging reaper.
CREATE TABLE generation_artifact_staging (
  submission_id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL,
  meta_key TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX generation_artifact_staging_age ON generation_artifact_staging(created_at);
CREATE INDEX generation_submissions_verified ON generation_submissions(job_id, verifying_at)
WHERE status = 'pending' AND passed = 1;

-- A runner may reclaim an expired job before the expiry reaper runs. Preserve
-- the expired attempt before its lease row is reused.
DROP TRIGGER generation_activity_reclaim;
CREATE TRIGGER generation_activity_reclaim AFTER UPDATE OF token_hash ON generation_leases
WHEN NEW.token_hash != OLD.token_hash BEGIN
  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, problem, expiry_key)
  SELECT OLD.app_id, OLD.job_id, OLD.user_id, OLD.expires_at, 'lease_expired', 1,
         'app:' || OLD.rowid || ':' || OLD.created_at
  WHERE OLD.state = 'open' AND OLD.expires_at <= NEW.created_at
    AND NOT EXISTS (SELECT 1 FROM generation_events e WHERE e.job_id = OLD.job_id
      AND e.user_id = OLD.user_id AND e.created_at >= OLD.created_at)
    AND NOT EXISTS (SELECT 1 FROM generation_activity g
      WHERE g.expiry_key = 'app:' || OLD.rowid || ':' || OLD.created_at);

  INSERT INTO generation_activity (app_id, subject_id, user_id, at, kind, detail)
  VALUES (NEW.app_id, NEW.job_id, NEW.user_id, NEW.created_at, 'claimed',
    json_object('leaseExpiresAt', NEW.expires_at));
END;
