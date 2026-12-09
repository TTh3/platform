-- Trusted transport provenance belongs outside client-supplied log JSON.
ALTER TABLE app_logs ADD COLUMN provenance TEXT NOT NULL DEFAULT 'client';
ALTER TABLE app_logs ADD COLUMN receipt_id TEXT;
ALTER TABLE app_logs ADD COLUMN attempt_id TEXT;
CREATE UNIQUE INDEX idx_app_logs_receipt ON app_logs(receipt_id) WHERE receipt_id IS NOT NULL;
CREATE INDEX idx_app_logs_attempt ON app_logs(app_id, attempt_id, id DESC);

-- Recording limits are observable without storing a second copy of the request.
CREATE TABLE proxy_receipt_gaps (
  app_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(app_id, user_id, day)
);
