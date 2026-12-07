/**
 * Content reporting (#894). A signed-in user of an app reports an item it shows;
 * the app's owner reviews the open reports in the console and resolves or
 * dismisses them. For community-generated assets (#727) the owner's reject-and-
 * requeue is the existing artifact withdrawal (DELETE .../generation/artifacts/:jobId).
 * The owner sees the reporter's GitHub login, never an email.
 */
import { type Context, Hono } from 'hono';
import { appExists } from '../lib/apps.js';
import { HttpError, requireAppUser, requireConsoleAppOwner } from '../lib/auth.js';
import { nativeBody } from '../lib/native-companion.js';
import type { Env } from '../types.js';

export const REPORT_REASONS = ['wrong', 'poor_quality', 'offensive', 'other'] as const;

export const REPORT_LIMITS = {
  contentIdChars: 200,
  contentTypeChars: 40,
  noteChars: 500,
  /** New reports one user may file in one app per hour. */
  perUserAppHour: 20,
  /** Open items listed to the owner. */
  groups: 200,
};

const HOUR_MS = 60 * 60_000;

export const reportRoutes = new Hono<{ Bindings: Env }>();

function text(value: unknown, max: number, name: string, required: boolean): string | null {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, `${name} is required`);
    return null;
  }
  if (typeof value !== 'string' || value.length > max)
    throw new HttpError(400, `${name} must be a string of at most ${max} characters`);
  const t = value.trim();
  if (!t && required) throw new HttpError(400, `${name} is required`);
  return t || null;
}

/**
 * Files one report of an item for a user already authorised for the app: validates the body, ignores a repeat of the
 * user's open report on the item, and refuses past the hourly cap. `fixed` names the item when the route knows it
 * (the Contribute job report); otherwise the body does.
 */
export async function fileReport(
  c: Context<{ Bindings: Env }>,
  appId: string,
  userId: string,
  b: Record<string, unknown>,
  fixed?: { contentId: string; contentType: string },
) {
  const contentId =
    fixed?.contentId ?? text(b.contentId, REPORT_LIMITS.contentIdChars, 'contentId', true)!;
  const contentType =
    fixed?.contentType ?? text(b.contentType, REPORT_LIMITS.contentTypeChars, 'contentType', false);
  const note = text(b.note, REPORT_LIMITS.noteChars, 'note', false);
  if (!REPORT_REASONS.includes(b.reason as (typeof REPORT_REASONS)[number]))
    throw new HttpError(400, `reason must be one of ${REPORT_REASONS.join(', ')}`);

  const db = c.env.DB;
  const now = Date.now();
  const open = await db
    .prepare(
      "SELECT 1 FROM content_reports WHERE app_id = ? AND content_id = ? AND reporter_id = ? AND status = 'open'",
    )
    .bind(appId, contentId, userId)
    .first();
  if (open) return { ok: true, duplicate: true };

  // Insert only while under the cap, in one statement, so concurrent requests cannot overshoot it.
  const r = await db
    .prepare(
      `INSERT INTO content_reports (id, app_id, content_id, content_type, reason, note, reporter_id, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE (SELECT COUNT(*) FROM content_reports WHERE app_id = ?2 AND reporter_id = ?7 AND created_at > ?9) < ?10
       ON CONFLICT DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      appId,
      contentId,
      contentType,
      b.reason,
      note,
      userId,
      now,
      now - HOUR_MS,
      REPORT_LIMITS.perUserAppHour,
    )
    .run();
  if (!r.meta.changes) {
    c.header('Retry-After', '3600');
    throw new HttpError(429, 'too many reports; try again later');
  }
  return { ok: true, duplicate: false };
}

/** POST /v1/apps/:appId/reports: report an item. A repeat of an open report is a no-op. */
reportRoutes.post('/apps/:appId/reports', async (c) => {
  const appId = c.req.param('appId');
  const user = await requireAppUser(c, appId);
  if (!(await appExists(c.env, appId))) return c.text('unknown app', 404);
  return c.json(await fileReport(c, appId, user.id, await nativeBody(c, 4096)));
});

interface ReportRow {
  id: string;
  content_id: string;
  content_type: string | null;
  reason: string;
  note: string | null;
  created_at: number;
  login: string | null;
}

/**
 * GET /v1/apps/:appId/reports: the owner's open reports grouped by content id,
 * most reported first. A group whose content id is the key of an accepted
 * generation job carries `generation.jobId`, so the console can reject and requeue it.
 */
reportRoutes.get('/apps/:appId/reports', async (c) => {
  const appId = c.req.param('appId');
  await requireConsoleAppOwner(c, appId);
  const db = c.env.DB;
  const { results } = await db
    .prepare(
      `SELECT r.id, r.content_id, r.content_type, r.reason, r.note, r.created_at, u.github_login AS login
       FROM content_reports r LEFT JOIN users u ON u.id = r.reporter_id
       WHERE r.app_id = ?1 AND r.status = 'open' ORDER BY r.created_at DESC`,
    )
    .bind(appId)
    .all<ReportRow>();
  const byContent = new Map<string, ReportRow[]>();
  for (const r of results) byContent.set(r.content_id, [...(byContent.get(r.content_id) ?? []), r]);
  const groups = [...byContent.entries()]
    .sort((a, b) => b[1].length - a[1].length || b[1][0]!.created_at - a[1][0]!.created_at)
    .slice(0, REPORT_LIMITS.groups);
  const ids = groups.map(([id]) => id);
  const jobs = ids.length
    ? (
        await db
          .prepare(
            `SELECT j.key, j.id FROM generation_jobs j JOIN generation_artifacts a ON a.job_id = j.id
             WHERE j.app_id = ? AND j.key IN (SELECT value FROM json_each(?))`,
          )
          .bind(appId, JSON.stringify(ids))
          .all<{ key: string; id: string }>()
      ).results
    : [];
  const jobOf = new Map(jobs.map((j) => [j.key, j.id]));
  return c.json({
    reports: groups.map(([contentId, rows]) => ({
      contentId,
      contentType: rows.find((r) => r.content_type)?.content_type ?? null,
      count: rows.length,
      reasons: rows.reduce<Record<string, number>>((m, r) => {
        m[r.reason] = (m[r.reason] ?? 0) + 1;
        return m;
      }, {}),
      latestAt: rows[0]!.created_at,
      generation: jobOf.has(contentId) ? { jobId: jobOf.get(contentId)! } : null,
      items: rows.map((r) => ({
        id: r.id,
        reason: r.reason,
        note: r.note,
        reporter: r.login,
        createdAt: r.created_at,
      })),
    })),
  });
});

/**
 * PUT /v1/apps/:appId/reports/decision: close every open report of one item as
 * `resolved` or `dismissed`. Returns how many were closed.
 */
reportRoutes.put('/apps/:appId/reports/decision', async (c) => {
  const appId = c.req.param('appId');
  const actor = (await requireConsoleAppOwner(c, appId)).id;
  const b = await nativeBody(c, 4096);
  if (typeof b.contentId !== 'string' || !['resolved', 'dismissed'].includes(b.status as string))
    throw new HttpError(400, 'send contentId and status resolved or dismissed');
  const r = await c.env.DB.prepare(
    `UPDATE content_reports SET status = ?3, decided_by = ?4, decided_at = ?5
     WHERE app_id = ?1 AND content_id = ?2 AND status = 'open'`,
  )
    .bind(appId, b.contentId, b.status, actor, Date.now())
    .run();
  return c.json({ closed: r.meta.changes });
});
