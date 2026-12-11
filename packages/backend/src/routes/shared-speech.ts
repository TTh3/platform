import { type Context, Hono } from 'hono';
import { FAS_APP_ROWS, HttpError, requireAdmin } from '../lib/auth.js';
import { diagnosticText } from '../lib/generation-activity.js';
import { setProblem } from '../lib/generation-models.js';
import { cpsBand, verdict } from '../lib/generation-verify.js';
import { nativeBody, nativeHash, nativeRandom } from '../lib/native-companion.js';
import {
  nativeSpeechBusy,
  publishSpeechGeneration,
  syncSpeechGeneration,
} from '../lib/shared-speech-generation.js';
import {
  checkedSpeechProfile,
  SPEECH_ATTEMPTS,
  SPEECH_MAX_BYTES,
  SPEECH_PROFILES,
} from '../lib/shared-speech-profiles.js';
import type { Env } from '../types.js';
import { boundedBody, GENERATION_LIMITS, hex, requireGenerationOwner } from './generation.js';

type Ctx = Context<{ Bindings: Env }>;
export const sharedSpeechRoutes = new Hono<{ Bindings: Env }>();

const MANDARIN = SPEECH_PROFILES[0];
const PROFILES = SPEECH_PROFILES;
const ID = /^[a-f0-9]{64}$/;
const BATCH = 100;
const TEXT_CHARS = 500;
const MAX_BYTES = SPEECH_MAX_BYTES;
const APP_DAILY = 250;
const GLOBAL_DAILY = 2_000;
const ATTEMPTS = SPEECH_ATTEMPTS;
const DAY = 86_400_000;
const PUBLIC_CACHE = 'public, max-age=30';

const HAS_REQUESTER = `EXISTS (
  SELECT 1 FROM speech_requests AS req JOIN apps ON apps.id = req.app_id
  WHERE req.clip_id = clip.id AND ${FAS_APP_ROWS}
)`;

type Clip = { id: string; profileId: string; text: string };
type Entry = {
  id: string;
  state: 'ready' | 'pending' | 'unavailable';
  text: string;
  profile_id: string;
  created_at: number;
  attempts: number;
  blocked_at: number | null;
  has_requester: number;
  rendition_id: string | null;
  sha256: string | null;
  duration_ms: number | null;
  reviewed_at: number | null;
  lease_until: number | null;
  native_busy: number;
};

const checkedProfile = checkedSpeechProfile;

async function readClips(c: Ctx): Promise<Clip[]> {
  const { clips } = await nativeBody(c, 320_000);
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > BATCH)
    throw new HttpError(400, `send 1 to ${BATCH} clips`);
  return Promise.all(
    clips.map(async (clip) => {
      const { id: profileId } = checkedProfile(clip?.profileId);
      const text = typeof clip?.text === 'string' ? clip.text.normalize('NFC').trim() : '';
      // Keep spacing and punctuation in standalone text. Long-form layout belongs to narration.
      if (!text || text.length > TEXT_CHARS || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))
        throw new HttpError(400, `expected standalone text of 1 to ${TEXT_CHARS} characters`);
      const id = await nativeHash(JSON.stringify(['speech-clip-v1', profileId, text]));
      return { id, profileId, text };
    }),
  );
}

async function limit(c: Ctx, key: string) {
  const result = await c.env.SPEECH_RATE?.limit({ key });
  if (result && !result.success) {
    c.header('Retry-After', '60');
    throw new HttpError(429, 'speech request rate exceeded');
  }
}

const readKey = (c: Ctx) => `read:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`;
const objectKey = (clipId: string, renditionId: string) => `speech/${clipId}/${renditionId}`;
const validId = (id: string) => {
  if (!ID.test(id)) throw new HttpError(404, 'unknown speech clip');
  return id;
};

/** A catalog withdrawal also reopens its compatibility jobs; never reuse their old rendition. */
function reopenNativeJobs(
  db: D1Database,
  id: string,
  renditionId: string | null,
  now: number,
  current: string,
) {
  const jobs = 'SELECT job_id FROM speech_generation_jobs WHERE clip_id = ?1';
  return [
    db
      .prepare(
        `INSERT INTO generation_artifact_staging (submission_id, object_key, meta_key, created_at)
       SELECT submission_id, object_key, meta_key, ?3 FROM generation_artifacts
       WHERE job_id IN (${jobs}) AND ${current} ON CONFLICT DO NOTHING`,
      )
      .bind(id, renditionId, now),
    db
      .prepare(
        `DELETE FROM generation_artifacts WHERE job_id IN (${jobs}) AND ${current} AND ?3 >= 0`,
      )
      .bind(id, renditionId, now),
    db
      .prepare(
        `UPDATE generation_submissions SET status = 'rejected',
       reason = 'withdrawn by the shared speech catalog admin', decided_at = ?3
       WHERE job_id IN (${jobs}) AND status IN ('pending', 'accepted') AND ${current}`,
      )
      .bind(id, renditionId, now),
    db
      .prepare(
        `UPDATE generation_leases SET state = 'released' WHERE job_id IN (${jobs})
       AND state = 'open' AND ${current} AND ?3 >= 0`,
      )
      .bind(id, renditionId, now),
    db
      .prepare(
        `UPDATE generation_jobs SET retry_epoch = retry_epoch + CASE WHEN status = 'open' THEN 1 ELSE 0 END,
       status = 'open' WHERE id IN (${jobs}) AND ${current} AND ?3 >= 0`,
      )
      .bind(id, renditionId, now),
  ];
}

/** One state resolver for lookup, detail, library filters and global counts. */
export function resolvedClips(now: number) {
  return `WITH entries AS (
    SELECT clip.id, clip.text, clip.profile_id, clip.created_at, clip.attempts, clip.blocked_at,
      max(coalesce(clip.lease_until, 0), coalesce((
        SELECT max(l.expires_at) FROM speech_generation_jobs sg
        JOIN generation_leases l ON l.job_id = sg.job_id AND l.state = 'open'
        WHERE sg.clip_id = clip.id
      ), 0)) AS lease_until,
      ${nativeSpeechBusy('clip.id', String(now))} AS native_busy,
      ${HAS_REQUESTER} AS has_requester, rendition.id AS rendition_id,
      rendition.sha256, rendition.duration_ms, rendition.reviewed_at
    FROM speech_clips AS clip
    LEFT JOIN speech_renditions AS rendition ON rendition.id = clip.rendition_id
      AND rendition.withdrawn_at IS NULL AND rendition.deleted_at IS NULL
  ), resolved AS (
    SELECT *, CASE WHEN rendition_id IS NOT NULL THEN 'ready'
      WHEN blocked_at IS NOT NULL OR NOT has_requester
        OR (attempts >= ${ATTEMPTS} AND NOT native_busy AND lease_until <= ${now})
      THEN 'unavailable' ELSE 'pending' END AS state FROM entries
  )`;
}

async function entries(db: D1Database, ids: string[]) {
  const { results } = await db
    .prepare(`${resolvedClips(Date.now())}
      SELECT * FROM resolved WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids))
    .all<Entry>();
  return new Map(results.map((entry) => [entry.id, entry]));
}

function describeClip(clipId: string, entry?: Entry) {
  if (!entry) return { clipId, state: 'missing' };
  if (entry.rendition_id) {
    return {
      clipId,
      state: 'ready',
      renditionId: entry.rendition_id,
      url: `/v1/generation/speech/${clipId}/audio/${entry.rendition_id}.m4a`,
      contentType: MANDARIN.contentType,
      durationMs: entry.duration_ms,
      sha256: entry.sha256,
      review: entry.reviewed_at === null ? 'unreviewed' : 'reviewed',
    };
  }
  return { clipId, state: entry.state };
}

sharedSpeechRoutes.get('/generation/speech/profiles', (c) => {
  c.header('Cache-Control', PUBLIC_CACHE);
  return c.json({
    profiles: PROFILES.filter((p) => !setProblem(p.model, p.modelVersion, p, p.language)),
  });
});

sharedSpeechRoutes.post('/generation/speech/lookup', async (c) => {
  await limit(c, readKey(c));
  const ids = (await readClips(c)).map(({ id }) => id);
  const found = await entries(c.env.DB, ids);
  c.header('Cache-Control', 'no-store');
  return c.json({ clips: ids.map((id) => describeClip(id, found.get(id))) });
});

sharedSpeechRoutes.post('/apps/:appId/generation/speech/requests', async (c) => {
  const appId = c.req.param('appId');
  await requireGenerationOwner(c, appId);
  await limit(c, `write:${appId}`);
  const clips = await readClips(c);
  const distinct = [...new Map(clips.map((clip) => [clip.id, clip])).values()];
  const now = Date.now();
  const db = c.env.DB;
  const distinctIds = JSON.stringify(distinct.map(({ id }) => id));
  // The same D1 transaction checks the full batch's budget, queues only misses,
  // and records references. Existing clips are free to reuse at the budget cap.
  const [, , result] = await db.batch<{ count: number }>([
    db
      .prepare(
        `INSERT INTO speech_clips (id, profile_id, text, queued_by_app, created_at)
       SELECT json_extract(clip.value, '$.id'), json_extract(clip.value, '$.profileId'),
              json_extract(clip.value, '$.text'), ?2, ?3
       FROM json_each(?1) AS clip
       WHERE (SELECT count(*) FROM json_each(?1) AS input
              WHERE json_extract(input.value, '$.id') NOT IN (SELECT id FROM speech_clips))
             <= min(
               ?5 - (SELECT count(*) FROM speech_clips WHERE created_at >= ?4 AND queued_by_app = ?2),
               ?6 - (SELECT count(*) FROM speech_clips WHERE created_at >= ?4)
             )
       ON CONFLICT(id) DO NOTHING`,
      )
      .bind(JSON.stringify(distinct), appId, now, now - (now % DAY), APP_DAILY, GLOBAL_DAILY),
    db
      .prepare(
        `INSERT INTO speech_requests (app_id, clip_id)
       SELECT ?2, id FROM speech_clips
       WHERE id IN (SELECT value FROM json_each(?1))
         AND EXISTS (SELECT 1 FROM apps WHERE id = ?2 AND ${FAS_APP_ROWS})
         AND (SELECT count(*) FROM speech_clips
              WHERE id IN (SELECT value FROM json_each(?1))) = json_array_length(?1)
       ON CONFLICT DO NOTHING`,
      )
      .bind(distinctIds, appId),
    db
      .prepare(
        `SELECT count(*) AS count FROM speech_requests
       WHERE app_id = ?2 AND clip_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(distinctIds, appId),
  ]);
  if (result?.results[0]?.count !== distinct.length)
    throw new HttpError(429, 'daily speech generation budget exceeded');
  await syncSpeechGeneration(db);
  const ids = clips.map(({ id }) => id);
  const found = await entries(db, ids);
  return c.json({ clips: ids.map((id) => describeClip(id, found.get(id))) });
});

sharedSpeechRoutes.get('/generation/speech', async (c) => {
  await limit(c, readKey(c));
  const q = (c.req.query('q') ?? '').normalize('NFC').trim();
  const state = c.req.query('state') ?? 'all';
  const profileId = c.req.query('profileId') ?? '';
  const cursor = c.req.query('cursor') ?? '';
  const rawLimit = c.req.query('limit') ?? '50';
  if (!['all', 'ready', 'pending', 'unavailable'].includes(state))
    throw new HttpError(400, 'expected state all, ready, pending or unavailable');
  if (cursor && !ID.test(cursor)) throw new HttpError(400, 'invalid speech cursor');
  if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || !Number.isSafeInteger(Number(rawLimit)))
    throw new HttpError(400, 'expected a positive integer limit');
  const pageLimit = Math.min(100, Number(rawLimit));
  const resolved = resolvedClips(Date.now());
  const [page, totals] = await c.env.DB.batch<
    | Entry
    | {
        total: number;
        ready: number;
        pending: number;
        unavailable: number;
      }
  >([
    c.env.DB.prepare(`${resolved}
      SELECT * FROM resolved WHERE (?1 = '' OR instr(lower(text), lower(?1)) > 0)
        AND (?2 = 'all' OR state = ?2) AND (?3 = '' OR profile_id = ?3)
        AND id > ?4 ORDER BY id LIMIT ?5`).bind(q, state, profileId, cursor, pageLimit + 1),
    c.env.DB.prepare(`${resolved}
      SELECT count(*) AS total, coalesce(sum(state = 'ready'), 0) AS ready,
        coalesce(sum(state = 'pending'), 0) AS pending,
        coalesce(sum(state = 'unavailable'), 0) AS unavailable FROM resolved`),
  ]);
  const rows = page!.results as Entry[];
  const clips = rows.slice(0, pageLimit).map((entry) => ({
    ...describeClip(entry.id, entry),
    text: entry.text,
    profileId: entry.profile_id,
    createdAt: entry.created_at,
  }));
  c.header('Cache-Control', PUBLIC_CACHE);
  return c.json({
    clips,
    nextCursor: rows.length > pageLimit ? rows[pageLimit - 1]!.id : null,
    counts: totals!.results[0],
  });
});

sharedSpeechRoutes.get('/generation/speech/:clipId', async (c) => {
  const id = validId(c.req.param('clipId'));
  await limit(c, readKey(c));
  const entry = (await entries(c.env.DB, [id])).get(id);
  if (!entry) throw new HttpError(404, 'unknown speech clip');
  c.header('Cache-Control', PUBLIC_CACHE);
  return c.json(describeClip(id, entry));
});

sharedSpeechRoutes.get('/generation/speech/:clipId/audio/:file', async (c) => {
  const id = validId(c.req.param('clipId'));
  const file = c.req.param('file');
  const rendition = await c.env.DB.prepare('SELECT rendition_id FROM speech_clips WHERE id = ?')
    .bind(id)
    .first<{ rendition_id: string | null }>();
  if (!rendition?.rendition_id || file !== `${rendition.rendition_id}.m4a`)
    throw new HttpError(404, 'unknown speech rendition');
  const object = await c.env.GENERATED?.get(objectKey(id, rendition.rendition_id));
  if (!object) throw new HttpError(404, 'speech audio unavailable');
  return new Response(object.body, {
    headers: {
      'Content-Type': MANDARIN.contentType,
      'Content-Length': String(object.size),
      'Cache-Control': 'public, max-age=3600, immutable',
      'Content-Disposition': 'inline',
    },
  });
});

// First-party pilot: a platform operator explicitly claims one clip at a time.
sharedSpeechRoutes.post('/generation/speech/claim', async (c) => {
  const user = await requireAdmin(c);
  if (!c.env.GENERATED) throw new HttpError(503, 'generation storage unavailable');
  const { profileId } = await nativeBody(c);
  const profile = checkedProfile(profileId);
  const now = Date.now();
  const token = nativeRandom();
  const leaseUntil = now + GENERATION_LIMITS.leaseMs;
  const clip = await c.env.DB.prepare(
    `UPDATE speech_clips SET leased_to = ?1, lease_hash = ?2, lease_until = ?3, attempts = attempts + 1
     WHERE id = (
       SELECT clip.id FROM speech_clips AS clip
       WHERE clip.profile_id = ?4 AND clip.rendition_id IS NULL AND clip.blocked_at IS NULL
         AND coalesce(clip.lease_until, 0) <= ?5 AND clip.attempts < ?6 AND ${HAS_REQUESTER}
         AND NOT ${nativeSpeechBusy('clip.id', '?5')}
         AND NOT EXISTS (SELECT 1 FROM speech_clips WHERE leased_to = ?1 AND lease_until > ?5)
       ORDER BY clip.created_at, clip.id LIMIT 1
     ) RETURNING id, text`,
  )
    .bind(user.id, await nativeHash(token), leaseUntil, profile.id, now, ATTEMPTS)
    .first<{ id: string; text: string }>();
  c.header('Cache-Control', 'private, no-store');
  if (!clip) return c.body(null, 204);
  return c.json({
    job: {
      clipId: clip.id,
      text: clip.text,
      profile,
      leaseToken: token,
      leaseExpiresAt: leaseUntil,
    },
  });
});

sharedSpeechRoutes.put('/generation/speech/:clipId/result', async (c) => {
  const user = await requireAdmin(c);
  const id = validId(c.req.param('clipId'));
  const bucket = c.env.GENERATED;
  if (!bucket) throw new HttpError(503, 'generation storage unavailable');
  const token = c.req.header('X-Lease-Token');
  if (!token || !ID.test(token)) throw new HttpError(403, 'invalid speech lease');
  const db = c.env.DB;
  const leaseHash = await nativeHash(token);
  const hasLease = `clip.id = ?1 AND clip.leased_to = ?2 AND clip.lease_hash = ?3 AND clip.lease_until > ?4
    AND clip.rendition_id IS NULL AND clip.blocked_at IS NULL AND ${HAS_REQUESTER}`;
  const clip = await db
    .prepare(`SELECT text, profile_id FROM speech_clips AS clip WHERE ${hasLease}`)
    .bind(id, user.id, leaseHash, Date.now())
    .first<{ text: string; profile_id: string }>();
  if (!clip) throw new HttpError(403, 'invalid speech lease');
  const profile = checkedProfile(clip.profile_id);
  if (c.req.header('Content-Type') !== profile.contentType)
    throw new HttpError(415, `expected ${profile.contentType}`);
  const bytes = await boundedBody(c, MAX_BYTES);
  if (!bytes) throw new HttpError(413, 'speech audio is too large');
  const [minCps, maxCps] = cpsBand(profile.language);
  const checked = verdict(bytes, profile.contentType, null, clip.text, { minCps, maxCps });
  if (!checked.ok || checked.durationMs === undefined)
    throw new HttpError(422, checked.reason ?? 'invalid speech audio');
  const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes));
  const rendition = crypto.randomUUID();
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO speech_renditions (id, clip_id, sha256, duration_ms, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(rendition, id, sha256, checked.durationMs, now, user.id)
    .run();
  await bucket.put(objectKey(id, rendition), bytes, {
    httpMetadata: { contentType: profile.contentType },
  });
  const promoted = await db
    .prepare(
      `UPDATE speech_clips AS clip SET rendition_id = ?5, leased_to = NULL, lease_hash = NULL, lease_until = NULL
     WHERE ${hasLease}`,
    )
    .bind(id, user.id, leaseHash, Date.now(), rendition)
    .run();
  if (!promoted.meta.changes) throw new HttpError(409, 'speech lease changed during upload');
  return c.json({ clipId: id, renditionId: rendition }, 201);
});

sharedSpeechRoutes.post('/generation/speech/:clipId/report', async (c) => {
  const user = await requireAdmin(c);
  const id = validId(c.req.param('clipId'));
  const token = c.req.header('X-Lease-Token');
  if (!token || !ID.test(token)) throw new HttpError(403, 'invalid speech lease');
  const { stage, message } = await nativeBody(c);
  if (
    (stage !== 'retrying' && stage !== 'failed') ||
    typeof message !== 'string' ||
    !message.trim() ||
    message.length > 300
  )
    throw new HttpError(400, 'expected a stage and a short diagnostic message');
  const db = c.env.DB;
  const now = Date.now();
  const hash = await nativeHash(token);
  const binding = [id, user.id, hash, now] as const;
  const current = 'id = ?1 AND leased_to = ?2 AND lease_hash = ?3 AND lease_until > ?4';
  const log = db
    .prepare(
      `INSERT INTO generation_activity (subject_id, user_id, at, kind, problem, message, detail)
     SELECT id, leased_to, ?4, 'runner_report', 1, ?5,
       json_object('runner', 'shared speech pilot', 'error', ?6, 'attempt', attempts)
     FROM speech_clips WHERE ${current}`,
    )
    .bind(...binding, stage, diagnosticText(message));
  const result =
    stage === 'failed'
      ? (
          await db.batch([
            log,
            db
              .prepare(
                `UPDATE speech_clips SET leased_to = NULL, lease_hash = NULL, lease_until = NULL WHERE ${current}`,
              )
              .bind(...binding),
          ])
        )[0]
      : await log.run();
  if (!result?.meta.changes) throw new HttpError(403, 'invalid speech lease');
  return c.body(null, 204);
});

sharedSpeechRoutes.put('/generation/speech/:clipId/review', async (c) => {
  const user = await requireAdmin(c);
  const id = validId(c.req.param('clipId'));
  const { renditionId, action } = await nativeBody(c);
  if (
    typeof renditionId !== 'string' ||
    (action !== 'review' && action !== 'withdraw' && action !== 'regenerate')
  )
    throw new HttpError(400, 'expected a rendition ID and review, withdraw or regenerate action');
  const db = c.env.DB;
  const now = Date.now();
  const current = 'EXISTS (SELECT 1 FROM speech_clips WHERE id = ?1 AND rendition_id = ?2)';
  const mark = db
    .prepare(
      `UPDATE speech_renditions SET ${action === 'review' ? 'reviewed' : 'withdrawn'}_at = ?3,
                                   ${action === 'review' ? 'reviewed' : 'withdrawn'}_by = ?4
     WHERE clip_id = ?1 AND id = ?2 AND ${current}`,
    )
    .bind(id, renditionId, now, user.id);
  const result =
    action === 'review'
      ? await mark.run()
      : (
          await db.batch([
            mark,
            ...reopenNativeJobs(db, id, renditionId, now, current),
            db
              .prepare(
                'UPDATE speech_clips SET rendition_id = NULL, blocked_at = ?, attempts = 0 WHERE id = ? AND rendition_id = ?',
              )
              .bind(action === 'withdraw' ? now : null, id, renditionId),
          ])
        )[0];
  if (!result?.meta.changes) throw new HttpError(409, 'speech rendition is no longer current');
  return c.body(null, 204);
});

sharedSpeechRoutes.post('/generation/speech/:clipId/reopen', async (c) => {
  await requireAdmin(c);
  const id = validId(c.req.param('clipId'));
  const db = c.env.DB;
  const now = Date.now();
  const current = `EXISTS (SELECT 1 FROM speech_clips WHERE id = ?1 AND rendition_id IS NULL
    AND coalesce(lease_until, 0) <= ?3 AND (blocked_at IS NOT NULL OR attempts >= ${ATTEMPTS})
    AND ?2 IS NULL AND NOT ${nativeSpeechBusy('?1', '?3')})`;
  const results = await db.batch([
    ...reopenNativeJobs(db, id, null, now, current),
    db
      .prepare(
        `UPDATE speech_clips SET blocked_at = NULL, attempts = 0, lease_until = NULL,
                             lease_hash = NULL, leased_to = NULL
       WHERE id = ?1 AND ${current}`,
      )
      .bind(id, null, now),
  ]);
  const result = results.at(-1)!;
  if (!result.meta.changes) throw new HttpError(409, 'speech clip is not eligible to reopen');
  return c.body(null, 204);
});

export async function pruneSpeechRenditions(env: Env, now = Date.now()) {
  if (!env.GENERATED) return;
  await syncSpeechGeneration(env.DB);
  await publishSpeechGeneration(env);
  // Leave a full day for a staged write to settle, well past the lease deadline.
  const { results } = await env.DB.prepare(
    `SELECT rendition.id, rendition.clip_id
     FROM speech_renditions AS rendition JOIN speech_clips AS clip ON clip.id = rendition.clip_id
     WHERE rendition.created_at < ? AND rendition.deleted_at IS NULL
       AND (clip.rendition_id IS NULL OR clip.rendition_id != rendition.id)
     ORDER BY rendition.created_at LIMIT 100`,
  )
    .bind(now - DAY)
    .all<{ id: string; clip_id: string }>();
  if (!results.length) return;
  await env.GENERATED.delete(results.map((r) => objectKey(r.clip_id, r.id)));
  await env.DB.prepare(
    'UPDATE speech_renditions SET deleted_at = ? WHERE id IN (SELECT value FROM json_each(?))',
  )
    .bind(now, JSON.stringify(results.map(({ id }) => id)))
    .run();
}
