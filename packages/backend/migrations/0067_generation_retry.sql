-- Eligibility must outlive the 14-day diagnostic-event retention. Keep only
-- the current attempt's outcome and a bounded claim count on its lease.
ALTER TABLE generation_jobs ADD COLUMN retry_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE generation_leases ADD COLUMN retry_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE generation_leases ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE generation_leases ADD COLUMN end_reason TEXT;
ALTER TABLE generation_leases ADD COLUMN retry_after INTEGER NOT NULL DEFAULT 0;

UPDATE generation_leases AS l SET
  end_reason = (SELECT e.reason FROM generation_events e
    WHERE e.job_id = l.job_id AND e.user_id = l.user_id AND e.created_at >= l.created_at),
  retry_after = coalesce((SELECT e.created_at + 900000 FROM generation_events e
    WHERE e.job_id = l.job_id AND e.user_id = l.user_id AND e.created_at >= l.created_at), 0);

CREATE TRIGGER generation_retry_event_insert AFTER INSERT ON generation_events BEGIN
  UPDATE generation_leases SET end_reason = NEW.reason, retry_after = NEW.created_at + 900000
  WHERE job_id = NEW.job_id AND user_id = NEW.user_id AND created_at <= NEW.created_at;
END;
CREATE TRIGGER generation_retry_event_update AFTER UPDATE ON generation_events BEGIN
  UPDATE generation_leases SET end_reason = NEW.reason, retry_after = NEW.created_at + 900000
  WHERE job_id = NEW.job_id AND user_id = NEW.user_id AND created_at <= NEW.created_at;
END;

-- An owner withdrawal deliberately requests a new version. Old attempts must
-- not reserve its replica slots or exhaust the new version's retry budget.
CREATE TRIGGER generation_retry_withdraw AFTER UPDATE OF status ON generation_jobs
WHEN OLD.status = 'accepted' AND NEW.status = 'open' BEGIN
  UPDATE generation_jobs SET retry_epoch = OLD.retry_epoch + 1 WHERE id = NEW.id;
END;

CREATE TRIGGER generation_retry_audit AFTER UPDATE OF token_hash ON generation_leases
WHEN OLD.token_hash != NEW.token_hash BEGIN
  INSERT INTO generation_audit (app_id, actor, action, target, detail, created_at)
  VALUES (NEW.app_id, NEW.user_id, 'job.retry', NEW.job_id,
    json_object('attempt', NEW.attempt_count, 'epoch', NEW.retry_epoch,
      'previousReason', OLD.end_reason, 'previousSubmissionId', OLD.submission_id), NEW.created_at);
END;
