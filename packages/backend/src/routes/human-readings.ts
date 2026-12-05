/** Bounded, publisher-curated human audio contributions (ADR-006, #937). */
import { Hono } from 'hono';
import { appExists } from '../lib/apps.js';
import { HttpError, requireAppOwner, requireAppUser } from '../lib/auth.js';
import { parseAudio } from '../lib/generation-audio.js';
import { isInternalCall } from '../lib/internal.js';
import { nativeBody } from '../lib/native-companion.js';
import type { Env } from '../types.js';
import { requireGenerationOwner } from './generation.js';

export const HUMAN_READING_LIMITS = {
  bytes: 25_000_000,
  durationMs: 30 * 60_000,
  retentionMs: 30 * 86400_000,
};
export const humanReadingRoutes = new Hono<{ Bindings: Env }>();
const root = '/apps/:appId/readings';
humanReadingRoutes.post('/internal/apps/:appId/human-readings/cleanup', async (c) => {
  if (!isInternalCall(c)) throw new HttpError(403, 'internal service only');
  await cleanupHumanReadings(c.env, { appId: c.req.param('appId') });
  return c.json({ ok: true });
});
interface Reading {
  id: string;
  app_id: string;
  item_key: string;
  text_hash: string;
  user_id: string;
  reader: string;
  license: string;
  status: string;
  object_key: string;
  bytes: number;
  content_type: string;
  duration_ms: number;
  sha256: string;
  created_at: number;
  note: string | null;
}
const valid = `FROM human_readings r JOIN human_reading_items i ON i.app_id=r.app_id AND i.key=r.item_key
  AND i.text_hash=r.text_hash AND i.active=1 JOIN apps a ON a.id=r.app_id AND (a.store IS NULL OR a.store='apps')
  JOIN users u ON u.id=r.user_id`;
const fields = (r: Reading) => ({
  id: r.id,
  key: r.item_key,
  reader: r.reader,
  license: r.license,
  status: r.status,
  bytes: r.bytes,
  contentType: r.content_type,
  durationMs: r.duration_ms,
  createdAt: r.created_at,
  note: r.note,
  url: `/v1/apps/${encodeURIComponent(r.app_id)}/readings/${r.id}/audio`,
});
function string(v: unknown, max: number) {
  if (typeof v !== 'string' || !v.trim() || v.length > max)
    throw new HttpError(400, 'invalid text field');
  return v.trim();
}
async function hash(bytes: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

// Only an owner or the pinned app main workflow defines public works that accept readings.
humanReadingRoutes.put(`${root}/catalog`, async (c) => {
  const appId = c.req.param('appId');
  await requireGenerationOwner(c, appId);
  const b = await nativeBody(c, 2_000_000);
  if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 500)
    throw new HttpError(400, '1–500 catalog items required');
  if (b.items.some((v) => !v || typeof v !== 'object' || Array.isArray(v)))
    throw new HttpError(400, 'invalid catalog item');
  const items = b.items.map((v: Record<string, unknown>) => ({
    key: string(v.key, 100),
    title: string(v.title, 200),
    language: string(v.language, 30),
    textHash: string(v.textHash, 64),
  }));
  if (
    new Set(items.map((i) => i.key)).size !== items.length ||
    items.some((i) => !/^[-a-zA-Z0-9_]+$/.test(i.key) || !/^[a-f0-9]{64}$/.test(i.textHash))
  )
    throw new HttpError(400, 'invalid or duplicate catalog key/hash');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE human_reading_items SET active=0 WHERE app_id=?').bind(appId),
    ...items.map((i) =>
      c.env.DB.prepare(`INSERT INTO human_reading_items(app_id,key,title,language,text_hash,active) VALUES(?,?,?,?,?,1)
      ON CONFLICT(app_id,key) DO UPDATE SET title=excluded.title,language=excluded.language,text_hash=excluded.text_hash,active=1`).bind(
        appId,
        i.key,
        i.title,
        i.language,
        i.textHash,
      ),
    ),
  ]);
  return c.json({ items: items.length });
});
humanReadingRoutes.get(`${root}/manifest`, async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT r.* ${valid} WHERE r.app_id=? AND r.status='approved'`,
  )
    .bind(c.req.param('appId'))
    .all<Reading>();
  c.header('Cache-Control', 'no-store');
  return c.json({
    recordings: rows.results.map((r) => {
      const { note, ...publicFields } = fields(r);
      return publicFields;
    }),
  });
});
humanReadingRoutes.get(`${root}/mine`, async (c) => {
  const appId = c.req.param('appId'),
    user = await requireAppUser(c, appId);
  const rows = await c.env.DB.prepare(
    `SELECT * FROM human_readings WHERE app_id=? AND user_id=? ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(appId, user.id)
    .all<Reading>();
  c.header('Cache-Control', 'private, no-store');
  return c.json({ recordings: rows.results.map(fields) });
});
humanReadingRoutes.get(`${root}/review`, async (c) => {
  const appId = c.req.param('appId');
  await requireAppOwner(c, appId);
  const rows = await c.env.DB.prepare(
    `SELECT r.* ${valid} WHERE r.app_id=? AND (r.status='approved' OR (r.status='pending' AND r.created_at>?)) ORDER BY (r.status='pending') DESC,r.created_at DESC LIMIT 1000`,
  )
    .bind(appId, Date.now() - HUMAN_READING_LIMITS.retentionMs)
    .all<Reading>();
  c.header('Cache-Control', 'private, no-store');
  return c.json({ recordings: rows.results.map(fields) });
});

humanReadingRoutes.post(`${root}/:key/submissions`, async (c) => {
  const appId = c.req.param('appId'),
    user = await requireAppUser(c, appId);
  if (!(await appExists(c.env, appId))) throw new HttpError(404, 'app not found');
  const attempt =
    await c.env.DB.prepare(`INSERT INTO human_reading_attempts(app_id,user_id,window_start,attempts) VALUES(?,?,?,1)
    ON CONFLICT(app_id,user_id,window_start) DO UPDATE SET attempts=attempts+1 WHERE attempts<20`)
      .bind(appId, user.id, Math.floor(Date.now() / 3600_000) * 3600_000)
      .run();
  if (!attempt.meta.changes)
    throw new HttpError(429, 'Too many upload attempts. Try again next hour.');
  const counts = await c.env.DB.prepare(`SELECT
    SUM(CASE WHEN user_id=?2 AND created_at>?3 THEN 1 ELSE 0 END) AS daily,
    SUM(CASE WHEN user_id=?2 AND status='pending' THEN 1 ELSE 0 END) AS mine,
    SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending
    FROM human_readings WHERE app_id=?1`)
    .bind(appId, user.id, Date.now() - 86400_000)
    .first<{ daily: number; mine: number; pending: number }>();
  if (counts && (counts.daily >= 5 || counts.mine >= 3 || counts.pending >= 500))
    throw new HttpError(429, 'Submission limit reached. Wait for review or try again tomorrow.');

  const item = await c.env.DB.prepare(
    'SELECT text_hash FROM human_reading_items WHERE app_id=? AND key=? AND active=1',
  )
    .bind(appId, c.req.param('key'))
    .first<{ text_hash: string }>();
  if (!item) throw new HttpError(404, 'this work is not accepting readings');
  if (!c.env.GENERATED) throw new HttpError(503, 'audio storage unavailable');
  const max = HUMAN_READING_LIMITS.bytes + 16_384;
  if (Number(c.req.header('Content-Length')) > max)
    throw new HttpError(413, 'recording too large (25 MB maximum)');
  const stream = c.req.raw.body?.getReader();
  if (!stream) throw new HttpError(400, 'recording required');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await stream.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await stream.cancel();
      throw new HttpError(413, 'recording too large (25 MB maximum)');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let form: FormData;
  try {
    form = await new Response(bytes, {
      headers: { 'Content-Type': c.req.header('Content-Type') ?? '' },
    }).formData();
  } catch {
    throw new HttpError(400, 'multipart audio upload required');
  }
  const reader = string(form.get('reader'), 100),
    audio = form.get('audio');
  if (form.get('textHash') !== item.text_hash)
    throw new HttpError(409, 'The poem text has changed. Reload before submitting a reading.');
  if (form.get('consent') !== 'CC-BY-4.0')
    throw new HttpError(400, 'publication permission (CC BY 4.0) required');
  if (!(audio instanceof File) || audio.size < 44) throw new HttpError(400, 'audio file required');
  if (audio.size > HUMAN_READING_LIMITS.bytes)
    throw new HttpError(413, 'recording too large (25 MB maximum)');
  const data = new Uint8Array(await audio.arrayBuffer());
  let parsed;
  try {
    parsed = parseAudio(data);
  } catch {
    throw new HttpError(400, 'Use a valid WAV, M4A/MP4 or Ogg Opus audio file');
  }
  if (
    !Number.isFinite(parsed.durationMs) ||
    parsed.durationMs < 1000 ||
    parsed.durationMs > HUMAN_READING_LIMITS.durationMs
  )
    throw new HttpError(400, 'reading must last 1 second to 30 minutes');
  const id = crypto.randomUUID(),
    objectKey = `h/${appId}/${id}`,
    now = Date.now();
  await c.env.GENERATED.put(objectKey, data, { httpMetadata: { contentType: parsed.type } });
  try {
    const r =
      await c.env.DB.prepare(`INSERT INTO human_readings(id,app_id,item_key,text_hash,user_id,reader,license,status,object_key,bytes,content_type,duration_ms,sha256,created_at)
      SELECT ?1,?2,?3,?4,?5,?6,'CC-BY-4.0','pending',?7,?8,?9,?10,?11,?12
      WHERE (SELECT COUNT(*) FROM human_readings WHERE app_id=?2 AND user_id=?5 AND created_at>?13)<5
      AND (SELECT COUNT(*) FROM human_readings WHERE app_id=?2 AND user_id=?5 AND status='pending')<3
      AND (SELECT COUNT(*) FROM human_readings WHERE app_id=?2 AND status='pending')<500
      AND EXISTS(SELECT 1 FROM human_reading_items WHERE app_id=?2 AND key=?3 AND text_hash=?4 AND active=1)
      AND EXISTS(SELECT 1 FROM users WHERE id=?5)`)
        .bind(
          id,
          appId,
          c.req.param('key'),
          item.text_hash,
          user.id,
          reader,
          objectKey,
          data.length,
          parsed.type,
          parsed.durationMs,
          await hash(data),
          now,
          now - 86400_000,
        )
        .run();
    if (!r.meta.changes)
      throw new HttpError(429, 'Submission limit reached. Wait for review or try again tomorrow.');
  } catch (e) {
    await c.env.GENERATED.delete(objectKey);
    throw e;
  }
  c.header('Cache-Control', 'private, no-store');
  return c.json({ id, status: 'pending' }, 201);
});

humanReadingRoutes.put(`${root}/:id/review`, async (c) => {
  const appId = c.req.param('appId'),
    owner = await requireAppOwner(c, appId),
    b = await nativeBody(c, 2048);
  if (!['approved', 'rejected'].includes(b.status as string))
    throw new HttpError(400, 'approve or reject the reading');
  const note = b.note == null || b.note === '' ? null : string(b.note, 500);
  const row = await c.env.DB.prepare(
    `SELECT r.* ${valid} WHERE r.app_id=? AND r.id=? AND r.status='pending' AND r.created_at>?`,
  )
    .bind(appId, c.req.param('id'), Date.now() - HUMAN_READING_LIMITS.retentionMs)
    .first<Reading>();
  if (!row) throw new HttpError(409, 'reading is no longer pending for this edition');
  if (b.status === 'approved' && !(await c.env.GENERATED?.head(row.object_key)))
    throw new HttpError(409, 'audio is unavailable');
  await c.env.DB.batch([
    ...(b.status === 'approved'
      ? [
          c.env.DB.prepare(`UPDATE human_readings SET status='withdrawn' WHERE app_id=? AND item_key=? AND status='approved'
      AND EXISTS(SELECT 1 FROM human_readings r JOIN human_reading_items i ON i.app_id=r.app_id AND i.key=r.item_key
        AND i.text_hash=r.text_hash AND i.active=1 WHERE r.id=? AND r.status='pending')`).bind(
            appId,
            row.item_key,
            row.id,
          ),
        ]
      : []),
    c.env.DB.prepare(`UPDATE human_readings SET status=?,note=?,reviewed_at=?,reviewed_by=? WHERE id=? AND status='pending'
      AND EXISTS(SELECT 1 FROM human_reading_items WHERE app_id=? AND key=? AND text_hash=? AND active=1)`).bind(
      b.status,
      note,
      Date.now(),
      owner.id,
      row.id,
      appId,
      row.item_key,
      row.text_hash,
    ),
  ]);
  await cleanupHumanReadings(c.env, { appId, expired: true });
  return c.json({ ok: true });
});
humanReadingRoutes.delete(`${root}/:id`, async (c) => {
  const appId = c.req.param('appId'),
    user = await requireAppUser(c, appId);
  const row = await c.env.DB.prepare('SELECT * FROM human_readings WHERE app_id=? AND id=?')
    .bind(appId, c.req.param('id'))
    .first<Reading>();
  if (!row) throw new HttpError(404, 'reading not found');
  if (row.user_id !== user.id) await requireAppOwner(c, appId);
  await c.env.DB.prepare("UPDATE human_readings SET status='withdrawn' WHERE id=?")
    .bind(row.id)
    .run();
  await c.env.GENERATED?.delete(row.object_key);
  return c.json({ ok: true });
});
humanReadingRoutes.get(`${root}/:id/audio`, async (c) => {
  const appId = c.req.param('appId');
  const row = await c.env.DB.prepare(`SELECT r.* ${valid} WHERE r.app_id=? AND r.id=?`)
    .bind(appId, c.req.param('id'))
    .first<Reading>();
  if (
    !row ||
    ['rejected', 'withdrawn'].includes(row.status) ||
    (row.status === 'pending' && row.created_at < Date.now() - HUMAN_READING_LIMITS.retentionMs)
  )
    throw new HttpError(404, 'audio unavailable');
  if (row.status !== 'approved') {
    const user = await requireAppUser(c, appId);
    if (user.id !== row.user_id) await requireAppOwner(c, appId);
  }
  const object = await c.env.GENERATED?.get(row.object_key);
  if (!object) throw new HttpError(404, 'audio unavailable');
  c.header('Cache-Control', 'private, no-store');
  c.header('Accept-Ranges', 'bytes');
  c.header('Content-Type', row.content_type);
  const range = c.req.header('Range');
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = match?.[1]
      ? Number(match[1])
      : match?.[2]
        ? Math.max(0, row.bytes - Number(match[2]))
        : NaN;
    const end = match?.[1] && match[2] ? Math.min(row.bytes - 1, Number(match[2])) : row.bytes - 1;
    if (!Number.isSafeInteger(start) || start < 0 || start >= row.bytes || end < start) {
      c.header('Content-Range', `bytes */${row.bytes}`);
      return c.body(null, 416);
    }
    const bytes = new Uint8Array(await object.arrayBuffer()).subarray(start, end + 1);
    c.header('Content-Range', `bytes ${start}-${end}/${row.bytes}`);
    c.header('Content-Length', String(bytes.length));
    return c.body(bytes, 206);
  }
  c.header('Content-Length', String(row.bytes));
  return c.body(object.body);
});

/** Removal is fail-closed: revoke visibility in D1 before deleting R2 bytes. */
export async function cleanupHumanReadings(
  env: Env,
  options: { userId?: string; appId?: string; expired?: boolean },
) {
  const where: string[] = [],
    binds: unknown[] = [];
  if (options.userId) {
    where.push('user_id=?');
    binds.push(options.userId);
  }
  if (options.appId) {
    where.push('app_id=?');
    binds.push(options.appId);
  }
  if (options.expired) {
    where.push(`(status IN ('rejected','withdrawn') OR (status='pending' AND created_at<?)
      OR NOT EXISTS(SELECT 1 FROM human_reading_items i WHERE i.app_id=human_readings.app_id AND i.key=human_readings.item_key AND i.text_hash=human_readings.text_hash AND i.active=1)
      OR NOT EXISTS(SELECT 1 FROM users u WHERE u.id=human_readings.user_id)
      OR NOT EXISTS(SELECT 1 FROM apps a WHERE a.id=human_readings.app_id))`);
    binds.push(Date.now() - HUMAN_READING_LIMITS.retentionMs);
  }
  if (!where.length) throw new Error('cleanup scope required');
  const clause = where.join(' AND ');
  const rows = await env.DB.prepare(
    `SELECT id,object_key FROM human_readings WHERE (${clause}) AND object_key!=''`,
  )
    .bind(...binds)
    .all<{ id: string; object_key: string }>();
  await env.DB.prepare(
    `UPDATE human_readings SET status='withdrawn' WHERE (${clause}) AND status IN ('pending','approved')`,
  )
    .bind(...binds)
    .run();
  if (rows.results.length && !env.GENERATED)
    throw new Error('audio storage unavailable during cleanup');
  for (const row of rows.results) {
    await env.GENERATED!.delete(row.object_key);
    await env.DB.prepare("UPDATE human_readings SET object_key='' WHERE id=?").bind(row.id).run();
  }
  if (options.userId || (options.appId && !options.expired)) {
    await env.DB.prepare(`DELETE FROM human_readings WHERE ${clause}`)
      .bind(...binds)
      .run();
    if (options.appId && !options.userId)
      await env.DB.prepare('DELETE FROM human_reading_items WHERE app_id=?')
        .bind(options.appId)
        .run();
  } else if (options.expired)
    await env.DB.prepare(
      "DELETE FROM human_readings WHERE status!='approved' AND created_at<? AND object_key=''",
    )
      .bind(Date.now() - HUMAN_READING_LIMITS.retentionMs)
      .run();

  if (options.userId)
    await env.DB.prepare('DELETE FROM human_reading_attempts WHERE user_id=?')
      .bind(options.userId)
      .run();
  else if (options.appId && !options.expired)
    await env.DB.prepare('DELETE FROM human_reading_attempts WHERE app_id=?')
      .bind(options.appId)
      .run();
  else if (options.expired)
    await env.DB.prepare('DELETE FROM human_reading_attempts WHERE window_start<?')
      .bind(Date.now() - 86400_000)
      .run();
  if (options.expired && !options.appId && !options.userId) await pruneOrphanHumanAudio(env);
}

/** One bounded page per scheduled prune, with a persistent cursor so later pages cannot starve. */
async function pruneOrphanHumanAudio(env: Env) {
  if (typeof env.GENERATED?.list !== 'function') return;
  const saved = await env.DB.prepare(
    'SELECT cursor FROM human_reading_cleanup_cursor WHERE id=1',
  ).first<{ cursor: string | null }>();
  const page = await env.GENERATED.list({
    prefix: 'h/',
    limit: 100,
    ...(saved?.cursor ? { cursor: saved.cursor } : {}),
  });
  const cutoff = Date.now() - 3600_000;
  for (const object of page.objects) {
    // The upload/INSERT worker cannot outlive this fence. New uploads are never reconciled.
    if (object.uploaded.getTime() > cutoff) continue;
    const referenced = await env.DB.prepare(
      'SELECT 1 FROM human_readings WHERE object_key=? LIMIT 1',
    )
      .bind(object.key)
      .first();
    if (!referenced) await env.GENERATED.delete(object.key);
  }
  await env.DB.prepare(`INSERT INTO human_reading_cleanup_cursor(id,cursor) VALUES(1,?)
    ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor`)
    .bind(page.truncated ? page.cursor : null)
    .run();
}
