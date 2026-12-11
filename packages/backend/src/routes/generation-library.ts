import { Hono } from 'hono';
import legacyFile from '../../config/legacy-audio-library.json';
import { FAS_APP_ROWS, HttpError } from '../lib/auth.js';
import { SPEECH_PROFILES } from '../lib/shared-speech-profiles.js';
import type { Env } from '../types.js';
import { resolvedClips } from './shared-speech.js';

export const generationLibraryRoutes = new Hono<{ Bindings: Env }>();

type Counts = { total: number; ready: number; pending: number; unavailable: number };
type LibraryRow = {
  id: string;
  origin: 'shared' | 'app';
  state: 'ready' | 'pending' | 'unavailable';
  clip_id: string | null;
  job_id: string | null;
  app_id: string | null;
  profile_id: string | null;
  created_at: number;
  text: string;
  text_chars: number;
  key: string | null;
  model: string | null;
  model_version: string | null;
  voice: string | null;
  language: string | null;
  oneliner: string | null;
  rendition_id: string | null;
  sha256: string | null;
  duration_ms: number | null;
  content_type: string | null;
  review: 'reviewed' | 'unreviewed' | 'needs_changes';
};

type LegacyEntry = {
  id: string;
  appId: string;
  key: string;
  text: string;
  textChars: number;
  url: string;
  sha256: string | null;
  model: string | null;
  modelVersion: string | null;
  voice: string | null;
  language: string | null;
  durationMs: number | null;
  review: 'reviewed' | 'unreviewed' | 'needs_changes';
  provenance: Record<string, unknown>;
  qualityWarning?: string;
  metaUrl?: string;
};

const legacyCatalog = legacyFile as LegacyEntry[];
const AUDIO_TYPES = "('audio/mp4', 'audio/ogg', 'audio/wav')";
const compareIds = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
// Match SQLite lower(): ASCII case insensitive, literal substring search.
const searchText = (text: string) =>
  text.normalize('NFC').replace(/[A-Z]/g, (c) => c.toLowerCase());

/** At most 1,000 digests per binding/result, never the multi-megabyte static catalog. */
function legacyDigestChecks(db: D1Database) {
  const hashes = [
    ...new Set(legacyCatalog.flatMap((entry) => (entry.sha256 ? [entry.sha256] : []))),
  ];
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < hashes.length; i += 1000) {
    statements.push(
      db
        .prepare(`WITH hashes AS (SELECT value AS sha256 FROM json_each(?))
      SELECT DISTINCT a.sha256 FROM generation_artifacts a
      JOIN generation_jobs j ON j.id = a.job_id AND j.status = 'accepted' AND j.app_id = a.app_id
      JOIN apps ON apps.id = a.app_id AND ${FAS_APP_ROWS}
      WHERE a.content_type IN ${AUDIO_TYPES} AND a.sha256 IN (SELECT sha256 FROM hashes)
      UNION
      SELECT x.sha256 FROM generation_submissions x
      JOIN apps ON apps.id = x.app_id AND ${FAS_APP_ROWS}
      WHERE x.status = 'rejected' AND x.reason = 'withdrawn by the app owner'
        AND x.sha256 IN (SELECT sha256 FROM hashes)
      UNION
      SELECT r.sha256 FROM speech_renditions r WHERE r.withdrawn_at IS NOT NULL
        AND r.sha256 IN (SELECT sha256 FROM hashes)`)
        .bind(JSON.stringify(hashes.slice(i, i + 1000))),
    );
  }
  return statements;
}

/** Publication metadata only: never scan quarantine or materialize app input text for counts. */
function library(now: number) {
  return `${resolvedClips(now)}, library AS (
    SELECT 'shared:' || id AS id, 'shared' AS origin, state, id AS clip_id,
      NULL AS job_id, NULL AS app_id, profile_id, created_at FROM resolved
    UNION ALL
    SELECT 'app:' || a.job_id, 'app', 'ready', NULL, a.job_id, a.app_id, NULL, a.accepted_at
    FROM generation_artifacts a
    JOIN generation_jobs j ON j.id = a.job_id AND j.status = 'accepted' AND j.app_id = a.app_id
    JOIN apps ON apps.id = a.app_id AND ${FAS_APP_ROWS}
    WHERE a.content_type IN ${AUDIO_TYPES}
      AND NOT EXISTS (SELECT 1 FROM speech_generation_jobs sg WHERE sg.job_id = a.job_id)
  )`;
}

generationLibraryRoutes.get('/generation/library', async (c) => {
  const rate = await c.env.SPEECH_RATE?.limit({
    key: `read:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`,
  });
  if (rate && !rate.success) {
    c.header('Retry-After', '60');
    throw new HttpError(429, 'generation library read rate exceeded');
  }
  const q = (c.req.query('q') ?? '').normalize('NFC').trim();
  const state = c.req.query('state') ?? 'all';
  const source = c.req.query('source') ?? 'all';
  const appId = c.req.query('appId') ?? '';
  const voice = c.req.query('voice') ?? '';
  const cursor = c.req.query('cursor') ?? '';
  const rawLimit = c.req.query('limit') ?? '50';
  if (!['all', 'ready', 'pending', 'unavailable'].includes(state))
    throw new HttpError(400, 'invalid library state');
  if (!['all', 'shared', 'app', 'legacy'].includes(source))
    throw new HttpError(400, 'invalid library source');
  if (
    cursor &&
    !/^(?:(?:app|shared):[a-f0-9]{64}|legacy:[a-z][a-z0-9-]{0,30}:[A-Za-z0-9_./-]{1,400})$/.test(
      cursor,
    )
  )
    throw new HttpError(400, 'invalid library cursor');
  if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(Number(rawLimit)) || Number(rawLimit) < 1)
    throw new HttpError(400, 'expected a positive integer limit');
  const limit = Math.min(100, Number(rawLimit));
  const cte = library(Date.now());
  const [page, counts, apps, sources, voices, activeApps, ...digestResults] = await c.env.DB.batch([
    c.env.DB.prepare(`${cte}, page AS (
      SELECT * FROM library l WHERE (?1 = 'all' OR l.state = ?1)
        AND (?2 = 'all' OR l.origin = ?2) AND (?3 = '' OR l.app_id = ?3) AND l.id > ?4
        AND (?8 = '' OR (l.origin = 'shared' AND EXISTS (
          SELECT 1 FROM json_each(?7) profile WHERE json_extract(profile.value, '$.id') = l.profile_id
            AND CAST(json_extract(profile.value, '$.voice') AS TEXT) = ?8
        )) OR (l.origin = 'app' AND EXISTS (
          SELECT 1 FROM generation_jobs j JOIN generation_sets s ON s.id = j.set_id
          WHERE j.id = l.job_id AND CAST(json_extract(s.params, '$.voice') AS TEXT) = ?8
        )))
        AND (?5 = '' OR (l.origin = 'shared' AND EXISTS (
          SELECT 1 FROM speech_clips sc WHERE sc.id = l.clip_id AND instr(lower(sc.text), lower(?5)) > 0
        )) OR (l.origin = 'app' AND EXISTS (
          SELECT 1 FROM generation_jobs j WHERE j.id = l.job_id
            AND instr(lower(json_extract(j.input, '$.text')), lower(?5)) > 0
        )))
      ORDER BY l.id LIMIT ?6
    ) SELECT p.*, substr(CASE WHEN p.origin = 'shared' THEN sc.text
          ELSE json_extract(j.input, '$.text') END, 1, 500) AS text,
      length(CASE WHEN p.origin = 'shared' THEN sc.text ELSE json_extract(j.input, '$.text') END) AS text_chars,
      j.key, coalesce(a.model, json_extract(profile.value, '$.model')) AS model,
      coalesce(a.model_version, json_extract(profile.value, '$.modelVersion')) AS model_version,
      CASE WHEN p.origin = 'shared' THEN json_extract(profile.value, '$.voice')
        ELSE CAST(json_extract(s.params, '$.voice') AS TEXT) END AS voice,
      CASE WHEN p.origin = 'shared' THEN json_extract(profile.value, '$.language') ELSE s.language END AS language,
      apps.oneliner, r.rendition_id, coalesce(a.sha256, r.sha256) AS sha256,
      coalesce(a.duration_ms, r.duration_ms) AS duration_ms,
      CASE WHEN p.origin = 'shared' THEN json_extract(profile.value, '$.contentType') ELSE a.content_type END AS content_type,
      CASE WHEN p.origin = 'shared' THEN CASE WHEN r.reviewed_at IS NULL THEN 'unreviewed' ELSE 'reviewed' END
        ELSE coalesce(x.review, 'unreviewed') END AS review
    FROM page p
    LEFT JOIN speech_clips sc ON sc.id = p.clip_id
    LEFT JOIN resolved r ON r.id = p.clip_id
    LEFT JOIN json_each(?7) profile ON json_extract(profile.value, '$.id') = p.profile_id
    LEFT JOIN generation_jobs j ON j.id = p.job_id
    LEFT JOIN generation_sets s ON s.id = j.set_id
    LEFT JOIN generation_artifacts a ON a.job_id = p.job_id
    LEFT JOIN generation_submissions x ON x.id = a.submission_id
    LEFT JOIN apps ON apps.id = p.app_id
    ORDER BY p.id`).bind(
      state,
      source,
      appId,
      cursor,
      q,
      limit + 1,
      JSON.stringify(SPEECH_PROFILES),
      voice,
    ),
    c.env.DB.prepare(`${cte} SELECT count(*) AS total,
      coalesce(sum(state = 'ready'), 0) AS ready, coalesce(sum(state = 'pending'), 0) AS pending,
      coalesce(sum(state = 'unavailable'), 0) AS unavailable FROM library`),
    c.env.DB.prepare(`${cte} SELECT l.app_id AS id, l.app_id AS name,
      count(*) AS count FROM library l JOIN apps ON apps.id = l.app_id
      GROUP BY l.app_id ORDER BY l.app_id`),
    c.env.DB.prepare(
      `${cte} SELECT origin AS id, count(*) AS count FROM library GROUP BY origin ORDER BY origin`,
    ),
    c.env.DB.prepare(`${cte} SELECT DISTINCT voice FROM (
      SELECT CAST(json_extract(s.params, '$.voice') AS TEXT) AS voice
      FROM library l JOIN generation_jobs j ON j.id = l.job_id
      JOIN generation_sets s ON s.id = j.set_id
      UNION ALL
      SELECT json_extract(profile.value, '$.voice') AS voice FROM library l
      JOIN json_each(?) profile ON json_extract(profile.value, '$.id') = l.profile_id
    ) WHERE voice IS NOT NULL AND voice != '' ORDER BY voice`).bind(
      JSON.stringify(SPEECH_PROFILES),
    ),
    c.env.DB.prepare(`SELECT id, oneliner FROM apps WHERE ${FAS_APP_ROWS}`),
    ...legacyDigestChecks(c.env.DB),
  ]);
  const rows = page!.results as unknown as LibraryRow[];
  const databaseClips = rows.map((row) => ({
    id: row.id,
    clipId: row.clip_id,
    kind: row.origin === 'shared' ? 'speech' : 'app',
    origin: row.origin,
    appId: row.app_id,
    sourceApp: row.app_id ? { id: row.app_id, oneliner: row.oneliner } : null,
    key: row.key,
    text: row.text ?? '',
    textChars: row.text_chars ?? 0,
    profileId: row.profile_id,
    model: row.model,
    modelVersion: row.model_version,
    voice: row.voice,
    language: row.language,
    createdAt: row.created_at,
    state: row.state,
    durationMs: row.state === 'ready' ? row.duration_ms : null,
    review: row.review,
    ...(row.state === 'ready'
      ? {
          url:
            row.origin === 'shared'
              ? `/v1/generation/speech/${row.clip_id}/audio/${row.rendition_id}.m4a`
              : `/v1/apps/${row.app_id}/generation/artifacts/${row.job_id}?v=${row.sha256!.slice(0, 16)}`,
          contentType: row.content_type,
          sha256: row.sha256,
        }
      : {}),
  }));
  const active = new Map(
    (
      activeApps!.results as unknown as {
        id: string;
        oneliner: string | null;
      }[]
    ).map((entry) => [entry.id, entry]),
  );
  const excludedHashes = new Set(
    digestResults.flatMap((result) =>
      (result.results as unknown as { sha256: string }[]).map((row) => row.sha256),
    ),
  );
  const seenHashes = new Set<string>();
  // Resolve byte duplicates globally, before filters, so every page/facet chooses the same owner.
  const eligibleLegacy = legacyCatalog
    .filter((entry) => active.has(entry.appId))
    .slice()
    .sort(compareIds)
    .filter((entry) => {
      if (!entry.sha256) return true;
      if (excludedHashes.has(entry.sha256) || seenHashes.has(entry.sha256)) return false;
      seenHashes.add(entry.sha256);
      return true;
    });
  const needle = searchText(q);
  const legacyPage = eligibleLegacy
    .filter(
      (entry) =>
        (state === 'all' || state === 'ready') &&
        (source === 'all' || source === 'legacy') &&
        (!appId || entry.appId === appId) &&
        (!voice || entry.voice === voice) &&
        entry.id > cursor &&
        (!q || searchText(entry.text).includes(needle)),
    )
    .slice(0, limit + 1)
    .map((entry) => ({
      id: entry.id,
      clipId: null,
      kind: 'app',
      origin: 'legacy',
      appId: entry.appId,
      sourceApp: active.get(entry.appId)!,
      key: entry.key,
      text: Array.from(entry.text).slice(0, 500).join(''),
      textChars: entry.textChars,
      profileId: null,
      model: entry.model,
      modelVersion: entry.modelVersion,
      voice: entry.voice,
      language: entry.language,
      createdAt: 0,
      state: 'ready',
      durationMs: entry.durationMs,
      review: entry.review,
      url: entry.url,
      contentType: /\.mp3(?:[?#]|$)/i.test(entry.url)
        ? 'audio/mpeg'
        : /\.wav(?:[?#]|$)/i.test(entry.url)
          ? 'audio/wav'
          : /\.ogg(?:[?#]|$)/i.test(entry.url)
            ? 'audio/ogg'
            : 'audio/mp4',
      ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
      provenance: entry.provenance,
      ...(entry.metaUrl ? { metaUrl: entry.metaUrl } : {}),
      ...(entry.qualityWarning ? { qualityWarning: entry.qualityWarning } : {}),
    }));
  // Each source supplies limit+1 candidates; this is sufficient for the stable merged page.
  const candidates = [...databaseClips, ...legacyPage].sort(compareIds);
  const clips = candidates.slice(0, limit);
  const globalCounts = counts!.results[0] as unknown as Counts;
  globalCounts.total += eligibleLegacy.length;
  globalCounts.ready += eligibleLegacy.length;
  const appCounts = new Map(
    (
      apps!.results as unknown as {
        id: string;
        name: string;
        count: number;
      }[]
    ).map((entry) => [entry.id, { ...entry }]),
  );
  const globalVoices = new Set(
    (voices!.results as unknown as { voice: string }[]).map(({ voice }) => voice),
  );
  for (const entry of eligibleLegacy) {
    const app = appCounts.get(entry.appId) ?? { id: entry.appId, name: entry.appId, count: 0 };
    app.count++;
    appCounts.set(entry.appId, app);
    if (entry.voice) globalVoices.add(entry.voice);
  }
  const globalSources = sources!.results as unknown as { id: string; count: number }[];
  if (eligibleLegacy.length) globalSources.push({ id: 'legacy', count: eligibleLegacy.length });
  c.header('Cache-Control', 'public, max-age=30');
  return c.json({
    clips,
    nextCursor: candidates.length > limit ? clips[limit - 1]!.id : null,
    counts: globalCounts,
    apps: [...appCounts.values()].sort(compareIds),
    sources: globalSources.sort(compareIds),
    voices: [...globalVoices].sort(),
  });
});
