-- Each requesting app gets an ordinary job, so existing native clients keep
-- their per-app opt-in, leases, verification and history. Only one alias of a
-- catalog clip may be in flight; the claim predicate enforces that atomically.
CREATE TABLE speech_generation_jobs (
  job_id TEXT PRIMARY KEY REFERENCES generation_jobs(id) ON DELETE CASCADE,
  clip_id TEXT NOT NULL REFERENCES speech_clips(id) ON DELETE CASCADE
);
CREATE INDEX speech_generation_jobs_clip ON speech_generation_jobs(clip_id);

-- Count native attempts together with the existing operator attempts. This is
-- durable (unlike the 14-day diagnostic log) and caps crashes across devices/apps.
CREATE TRIGGER speech_generation_claim AFTER INSERT ON generation_leases
WHEN EXISTS (SELECT 1 FROM speech_generation_jobs WHERE job_id = NEW.job_id) BEGIN
  UPDATE speech_clips SET attempts = attempts + 1
  WHERE id = (SELECT clip_id FROM speech_generation_jobs WHERE job_id = NEW.job_id);
END;
CREATE TRIGGER speech_generation_reclaim AFTER UPDATE OF token_hash ON generation_leases
WHEN NEW.token_hash != OLD.token_hash
 AND EXISTS (SELECT 1 FROM speech_generation_jobs WHERE job_id = NEW.job_id) BEGIN
  UPDATE speech_clips SET attempts = attempts + 1
  WHERE id = (SELECT clip_id FROM speech_generation_jobs WHERE job_id = NEW.job_id);
END;
