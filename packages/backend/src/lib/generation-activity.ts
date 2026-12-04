import { HttpError } from './auth.js';
import { queryLimit } from './paging.js';

const KEEP_MS = 14 * 24 * 60 * 60_000;

export function diagnosticText(text: string): string {
  return text
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:glt_|ndev_|gh[pousr]_|github_pat_)[\w-]+/gi, '[redacted]');
}

type ActivityRow = {
  id: number;
  app_id: string | null;
  subject_id: string;
  subject_key: string | null;
  at: number;
  kind: string;
  problem: number;
  message: string | null;
  detail: string | null;
  contributor: string | null;
};

export async function generationActivity(
  db: D1Database,
  appId: string | null,
  query: { before?: string; problems?: string; limit?: string; job?: string },
) {
  const before = query.before === undefined ? undefined : /^(\d+):(\d+)$/.exec(query.before);
  const beforeAt = before ? Number(before[1]) : null;
  const beforeId = before ? Number(before[2]) : null;
  if (
    before === null ||
    (beforeAt !== null &&
      (!Number.isSafeInteger(beforeAt) || !Number.isSafeInteger(beforeId) || beforeId! < 1))
  )
    throw new HttpError(400, 'invalid generation log cursor');
  const limit = queryLimit(query.limit, 50, 100);
  const job = query.job?.trim() || null;
  if (job && job.length > 200) throw new HttpError(400, 'invalid job filter');
  const source =
    appId === null
      ? 'generation_activity'
      : `(
        SELECT * FROM generation_activity WHERE app_id = ?1
        UNION ALL
        SELECT g.* FROM speech_requests r JOIN generation_activity g ON g.subject_id = r.clip_id
        WHERE r.app_id = ?1 AND g.app_id IS NULL
      )`;
  const { results } = await db
    .prepare(
      `SELECT activity.id, activity.app_id, activity.subject_id, j.key AS subject_key,
              activity.at, activity.kind, activity.problem, activity.message, activity.detail,
              u.github_login AS contributor
       FROM ${source} activity
       LEFT JOIN generation_jobs j ON activity.app_id IS NOT NULL AND j.id = activity.subject_id
       LEFT JOIN users u ON u.id = activity.user_id
       WHERE (activity.at, activity.id) < (
         coalesce(?2, 9223372036854775807), coalesce(?3, 9223372036854775807)
       )
       AND activity.at >= ?4
       AND (?5 = 0 OR activity.problem = 1)
       AND (?6 IS NULL OR instr(activity.subject_id, ?6) > 0 OR instr(j.key, ?6) > 0)
       ORDER BY activity.at DESC, activity.id DESC LIMIT ?7`,
    )
    .bind(
      appId,
      beforeAt,
      beforeId,
      Date.now() - KEEP_MS,
      query.problems === '1' ? 1 : 0,
      job,
      limit + 1,
    )
    .all<ActivityRow>();
  const page = results.slice(0, limit);
  return {
    events: page.map((row) => ({
      id: row.id,
      appId: row.app_id,
      jobId: row.subject_id,
      key: row.subject_key,
      at: row.at,
      kind: row.kind,
      problem: !!row.problem,
      message: row.message === null ? null : diagnosticText(row.message),
      // Shared operator identity stays out of app-owner logs.
      contributor: row.app_id === null && appId !== null ? null : row.contributor,
      detail: row.detail
        ? JSON.parse(row.detail, (_key, value: unknown) =>
            typeof value === 'string' ? diagnosticText(value) : value,
          )
        : null,
    })),
    nextCursor: results.length > limit ? `${page.at(-1)!.at}:${page.at(-1)!.id}` : null,
  };
}

export async function pruneGenerationActivity(db: D1Database, now = Date.now()) {
  const since = now - KEEP_MS;
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO generation_activity
           (app_id, subject_id, user_id, at, kind, problem, expiry_key)
         SELECT l.app_id, l.job_id, l.user_id, l.expires_at, 'lease_expired', 1,
                'app:' || l.rowid || ':' || l.created_at
         FROM generation_leases l JOIN apps a ON a.id = l.app_id
         WHERE l.state = 'open' AND l.expires_at BETWEEN ?1 AND ?2
           AND NOT EXISTS (SELECT 1 FROM generation_events e WHERE e.job_id = l.job_id
             AND e.user_id = l.user_id AND e.created_at >= l.created_at)
           AND NOT EXISTS (SELECT 1 FROM generation_activity g
             WHERE g.expiry_key = 'app:' || l.rowid || ':' || l.created_at)
         ORDER BY l.expires_at LIMIT 500`,
      )
      .bind(since, now),
    db
      .prepare(
        `INSERT OR IGNORE INTO generation_activity
           (subject_id, user_id, at, kind, problem, expiry_key)
         SELECT c.id, c.leased_to, c.lease_until, 'lease_expired', 1,
                'shared:' || c.id || ':' || c.lease_until
         FROM speech_clips c
         WHERE c.lease_until BETWEEN ?1 AND ?2 AND c.lease_hash IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM generation_activity g
             WHERE g.expiry_key = 'shared:' || c.id || ':' || c.lease_until)
         ORDER BY c.lease_until LIMIT 500`,
      )
      .bind(since, now),
    db
      .prepare(
        'DELETE FROM generation_activity WHERE id IN (SELECT id FROM generation_activity WHERE at < ? ORDER BY at LIMIT 5000)',
      )
      .bind(since),
  ]);
}
