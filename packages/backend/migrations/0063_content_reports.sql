-- Content reporting (#894): a signed-in user reports an item an app shows
-- (content_id is the app's own stable id for it). Moderation records, not app
-- data (ADR-004). The owner sees the reporter's GitHub login only, joined from
-- users at read time. One open report per user and item: a repeat is a no-op
-- until the owner resolves or dismisses it. Deleted with the reporter's account.
CREATE TABLE content_reports (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  content_id TEXT NOT NULL,
  content_type TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('wrong', 'poor_quality', 'offensive', 'other')),
  note TEXT,
  reporter_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at INTEGER NOT NULL,
  decided_by TEXT,
  decided_at INTEGER
);
CREATE UNIQUE INDEX content_reports_one_open ON content_reports(app_id, content_id, reporter_id)
  WHERE status = 'open';
CREATE INDEX content_reports_app ON content_reports(app_id, status, content_id);
CREATE INDEX content_reports_reporter ON content_reports(reporter_id, app_id, created_at);
