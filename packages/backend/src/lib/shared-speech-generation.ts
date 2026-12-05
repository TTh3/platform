import type { Env } from '../types.js';
import { FAS_APP_ROWS } from './apps.js';
import { cpsBand } from './generation-verify.js';
import { nativeHash } from './native-companion.js';
import {
  checkedSpeechProfile,
  SPEECH_ATTEMPTS,
  SPEECH_MAX_BYTES,
  SPEECH_PROFILES,
} from './shared-speech-profiles.js';

/** Additional eligibility of a projected job (`j`), shared by discovery and claim. */
export function sharedGenerationClaimable(_user: string, now: string): string {
  const profiles = SPEECH_PROFILES.filter((profile) => {
    try {
      checkedSpeechProfile(profile.id);
      return true;
    } catch {
      return false;
    }
  })
    .map(({ id }) => `'${id}'`)
    .join(', ');
  return `NOT EXISTS (
    SELECT 1 FROM speech_generation_jobs sg JOIN speech_clips sc ON sc.id = sg.clip_id
    WHERE sg.job_id = j.id AND (
      ${profiles ? `sc.profile_id NOT IN (${profiles})` : '1'}
      OR sc.rendition_id IS NOT NULL OR sc.blocked_at IS NOT NULL OR sc.attempts >= ${SPEECH_ATTEMPTS}
      OR coalesce(sc.lease_until, 0) > ${now}
      OR NOT EXISTS (SELECT 1 FROM speech_requests sr JOIN apps ON apps.id = sr.app_id
        WHERE sr.clip_id = sc.id AND sr.app_id = j.app_id AND ${FAS_APP_ROWS})
      OR ${nativeSpeechBusy('sc.id', now)}
    )
  )`;
}

/** A catalog claim and all per-app aliases share one global slot. */
export function nativeSpeechBusy(clip: string, now: string): string {
  return `EXISTS (
    SELECT 1 FROM speech_generation_jobs sibling
    WHERE sibling.clip_id = ${clip} AND (
      EXISTS (SELECT 1 FROM generation_leases l WHERE l.job_id = sibling.job_id
        AND l.state = 'open' AND l.expires_at > ${now})
      OR EXISTS (SELECT 1 FROM generation_submissions x WHERE x.job_id = sibling.job_id
        AND x.status = 'pending')
      OR EXISTS (SELECT 1 FROM generation_artifacts a JOIN generation_jobs aj ON aj.id = a.job_id
        WHERE a.job_id = sibling.job_id AND aj.status = 'accepted')
    )
  )`;
}

/**
 * Idempotent reconciliation includes old catalog requests, not just new writes.
 * A bounded batch runs before discovery/claim and from the scheduled cleanup.
 * All projected text was supplied by an authorized publisher to the public catalog.
 */
export async function syncSpeechGeneration(db: D1Database): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT r.app_id, c.id, c.profile_id, c.text, c.created_at
     FROM speech_requests r JOIN speech_clips c ON c.id = r.clip_id
     JOIN apps ON apps.id = r.app_id AND ${FAS_APP_ROWS}
     WHERE NOT EXISTS (
       SELECT 1 FROM speech_generation_jobs sg JOIN generation_jobs j ON j.id = sg.job_id
       WHERE sg.clip_id = c.id AND j.app_id = r.app_id
     ) ORDER BY c.created_at, c.id, r.app_id LIMIT 500`,
    )
    .all<{ app_id: string; id: string; profile_id: string; text: string; created_at: number }>();
  const sets = new Map<string, Record<string, unknown>>();
  const jobs = [];
  for (const clip of results) {
    // Unknown or disabled profiles are never runnable through this compatibility path.
    let profile;
    try {
      profile = checkedSpeechProfile(clip.profile_id);
    } catch {
      continue;
    }
    const setId = `speech:${clip.app_id}:${profile.id}`;
    const id = await nativeHash(JSON.stringify(['speech-generation-v1', clip.app_id, clip.id]));
    sets.set(setId, {
      id: setId,
      appId: clip.app_id,
      model: profile.model,
      modelVersion: profile.modelVersion,
      params: { voice: profile.voice, speed: profile.speed },
      formats: [profile.contentType],
      createdAt: clip.created_at,
      language: profile.language,
      minCps: cpsBand(profile.language)[0],
      maxCps: cpsBand(profile.language)[1],
    });
    jobs.push({
      id,
      setId,
      appId: clip.app_id,
      clipId: clip.id,
      text: clip.text,
      createdAt: clip.created_at,
    });
  }
  if (!jobs.length) return;
  // Three statements rather than one statement per clip keep historical backfills
  // inside D1's per-invocation query budget. Each read reconciles at most 500 references.
  const body = JSON.stringify(jobs);
  await db.batch([
    db
      .prepare(
        `INSERT INTO generation_sets
        (id, app_id, kind, model, model_version, params, formats, max_bytes,
         replicas, require_attestation, created_by, created_at, language, min_cps, max_cps)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.appId'), 'tts',
         json_extract(value, '$.model'), json_extract(value, '$.modelVersion'),
         json_extract(value, '$.params'), json_extract(value, '$.formats'), ?2,
         1, 0, 'shared-speech', json_extract(value, '$.createdAt'), json_extract(value, '$.language'),
         json_extract(value, '$.minCps'), json_extract(value, '$.maxCps')
       FROM json_each(?1) WHERE 1 ON CONFLICT(id) DO NOTHING`,
      )
      .bind(JSON.stringify([...sets.values()]), SPEECH_MAX_BYTES),
    db
      .prepare(
        `INSERT INTO generation_jobs (id, set_id, app_id, key, input, status, created_at)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.setId'),
         json_extract(value, '$.appId'), 'speech/' || json_extract(value, '$.clipId'),
         json_object('text', json_extract(value, '$.text')), 'open', json_extract(value, '$.createdAt')
       FROM json_each(?1) WHERE 1 ON CONFLICT DO NOTHING`,
      )
      .bind(body),
    db
      .prepare(
        `INSERT INTO speech_generation_jobs (job_id, clip_id)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.clipId')
       FROM json_each(?1) WHERE 1 ON CONFLICT DO NOTHING`,
      )
      .bind(body),
  ]);
}

/**
 * Native uploads first pass the ordinary verifier. Copy their immutable accepted
 * bytes into catalog-owned storage before atomically choosing a rendition. A
 * fresh staging ID per copy keeps a late reaper from deleting a retry's bytes;
 * the catalog compare-and-set makes publication idempotent.
 */
export async function publishSpeechGeneration(env: Env, submissionId?: string): Promise<void> {
  if (!env.GENERATED) return;
  const db = env.DB;
  const { results } = await db
    .prepare(
      `SELECT c.id AS clip_id, c.profile_id, a.submission_id, a.object_key,
       a.sha256, a.duration_ms, a.user_id, a.accepted_at
     FROM speech_generation_jobs sg JOIN speech_clips c ON c.id = sg.clip_id
     JOIN generation_artifacts a ON a.job_id = sg.job_id
     JOIN generation_jobs j ON j.id = a.job_id AND j.status = 'accepted'
     WHERE c.rendition_id IS NULL AND c.blocked_at IS NULL
       AND (?1 IS NULL OR a.submission_id = ?1)
       AND NOT EXISTS (SELECT 1 FROM generation_blocks b WHERE b.app_id = a.app_id AND b.user_id = a.user_id)
       AND EXISTS (SELECT 1 FROM speech_requests sr JOIN apps ON apps.id = sr.app_id
         WHERE sr.clip_id = c.id AND ${FAS_APP_ROWS})
     ORDER BY a.accepted_at, a.submission_id LIMIT 100`,
    )
    .bind(submissionId ?? null)
    .all<{
      clip_id: string;
      profile_id: string;
      submission_id: string;
      object_key: string;
      sha256: string;
      duration_ms: number;
      user_id: string | null;
      accepted_at: number;
    }>();
  for (const row of results) {
    let profile;
    try {
      profile = checkedSpeechProfile(row.profile_id);
    } catch {
      // A revoked profile must not publish or stop cleanup for other profiles.
      continue;
    }
    const renditionId = crypto.randomUUID();
    const key = `speech/${row.clip_id}/${renditionId}`;
    await db
      .prepare(
        `INSERT INTO speech_renditions (id, clip_id, sha256, duration_ms, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .bind(renditionId, row.clip_id, row.sha256, row.duration_ms, Date.now(), row.user_id)
      .run();
    const source = await env.GENERATED.get(row.object_key);
    if (!source) throw new Error('accepted shared speech source is unavailable');
    await env.GENERATED.put(key, await source.arrayBuffer(), {
      httpMetadata: { contentType: profile.contentType },
    });
    await db
      .prepare(
        `UPDATE speech_clips SET rendition_id = ?2, leased_to = NULL, lease_hash = NULL, lease_until = NULL
       WHERE id = ?1 AND rendition_id IS NULL AND blocked_at IS NULL
         AND EXISTS (SELECT 1 FROM generation_artifacts a JOIN generation_jobs j ON j.id = a.job_id
           WHERE a.submission_id = ?3 AND j.status = 'accepted'
             AND NOT EXISTS (SELECT 1 FROM generation_blocks b WHERE b.app_id = a.app_id AND b.user_id = a.user_id))
         AND EXISTS (SELECT 1 FROM speech_renditions r WHERE r.id = ?2 AND r.deleted_at IS NULL)
         AND EXISTS (SELECT 1 FROM speech_requests sr JOIN apps ON apps.id = sr.app_id
           WHERE sr.clip_id = ?1 AND ${FAS_APP_ROWS})`,
      )
      .bind(row.clip_id, renditionId, row.submission_id)
      .run();
  }
}
