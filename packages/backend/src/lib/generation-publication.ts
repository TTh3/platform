import type { Env } from '../types.js';

/**
 * Copy both objects before publishing. A D1 transaction chooses the winner
 * and accepts the job. Staging records let the reaper find abandoned copies.
 */
export async function acceptSubmission(
  env: Env,
  submissionId: string,
  durationMs: number | null,
): Promise<'accepted' | 'superseded'> {
  const db = env.DB;
  const bucket = env.GENERATED!;
  const sub = await db
    .prepare(
      `SELECT x.*, j.status AS job_status
       FROM generation_submissions x JOIN generation_jobs j ON j.id = x.job_id
       WHERE x.id = ?`,
    )
    .bind(submissionId)
    .first<{
      id: string;
      app_id: string;
      job_id: string;
      object_key: string;
      meta_key: string | null;
      content_type: string;
      status: string;
      job_status: string;
    }>();
  if (sub?.status === 'accepted') return 'accepted';
  if (sub?.status !== 'pending') return 'superseded';

  const objectKey = `a/${sub.app_id}/${sub.job_id}/${sub.id}`;
  const metaKey = sub.meta_key ? `${objectKey}.meta` : null;
  if (sub.job_status === 'open') {
    await db
      .prepare(
        `INSERT INTO generation_artifact_staging (submission_id, object_key, meta_key, created_at)
       SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (
         SELECT 1 FROM generation_submissions WHERE id = ?1 AND status = 'pending'
       ) ON CONFLICT DO NOTHING`,
      )
      .bind(sub.id, objectKey, metaKey, Date.now())
      .run();
    try {
      const copies: [string, string, string][] = [[sub.object_key, objectKey, sub.content_type]];
      if (sub.meta_key && metaKey) copies.push([sub.meta_key, metaKey, 'application/json']);
      for (const [from, to, contentType] of copies) {
        const object = await bucket.get(from);
        if (!object) throw new Error(`quarantined object ${from} is missing`);
        await bucket.put(to, await object.arrayBuffer(), { httpMetadata: { contentType } });
      }
    } catch (error) {
      // Another verifier may have published this submission and cleared quarantine.
      const current = await db
        .prepare('SELECT status FROM generation_submissions WHERE id = ?')
        .bind(sub.id)
        .first<{ status: string }>();
      if (current?.status === 'accepted') return 'accepted';
      if (current?.status !== 'pending') return 'superseded';
      throw error;
    }
  }

  const now = Date.now();
  const stillPending =
    "EXISTS (SELECT 1 FROM generation_submissions WHERE id = ?1 AND status = 'pending')";
  const [, , accepted, , , , result] = await db.batch<{ status: string }>([
    // Older workers reserved the artifact row before copying. An open job's
    // reservation is never public in this flow and can be replaced on recovery.
    db
      .prepare(
        `DELETE FROM generation_artifacts WHERE job_id = ?2 AND ${stillPending} AND ?3
       AND EXISTS (SELECT 1 FROM generation_jobs WHERE id = ?2 AND status = 'open')`,
      )
      .bind(sub.id, sub.job_id, sub.job_status === 'open' ? 1 : 0),
    db
      .prepare(
        `INSERT INTO generation_artifacts (job_id, set_id, app_id, key, submission_id, user_id, device_kind, attestation,
         object_key, meta_key, bytes, content_type, duration_ms, sha256, model, model_version, accepted_at)
       SELECT j.id, x.set_id, x.app_id, j.key, x.id, x.user_id, x.device_kind, x.attestation,
         ?3, ?4, x.bytes, x.content_type, ?5, x.sha256, s.model, s.model_version, ?6
       FROM generation_submissions x JOIN generation_jobs j ON j.id = x.job_id
       JOIN generation_sets s ON s.id = x.set_id
       WHERE x.id = ?1 AND j.id = ?2 AND x.status = 'pending' AND j.status = 'open' AND ?7
       ON CONFLICT DO NOTHING`,
      )
      .bind(
        sub.id,
        sub.job_id,
        objectKey,
        metaKey,
        durationMs,
        now,
        sub.job_status === 'open' ? 1 : 0,
      ),
    db
      .prepare(
        `UPDATE generation_submissions SET status = 'accepted', decided_at = ?
       WHERE id = ? AND status = 'pending'
       AND EXISTS (SELECT 1 FROM generation_artifacts WHERE submission_id = ?)`,
      )
      .bind(now, sub.id, sub.id),
    db
      .prepare(
        `UPDATE generation_jobs SET status = 'accepted' WHERE id = ? AND status = 'open'
       AND EXISTS (SELECT 1 FROM generation_artifacts a JOIN generation_submissions x ON x.id = a.submission_id
         WHERE a.job_id = ? AND a.submission_id = ? AND x.status = 'accepted')`,
      )
      .bind(sub.job_id, sub.job_id, sub.id),
    db
      .prepare(
        `UPDATE generation_submissions SET status = 'superseded', decided_at = ?
       WHERE job_id = ? AND status = 'pending'
       AND EXISTS (SELECT 1 FROM generation_jobs WHERE id = ? AND status = 'accepted')`,
      )
      .bind(now, sub.job_id, sub.job_id),
    db
      .prepare(
        `DELETE FROM generation_artifact_staging WHERE submission_id = ?
       AND EXISTS (SELECT 1 FROM generation_artifacts WHERE submission_id = ?)`,
      )
      .bind(sub.id, sub.id),
    db.prepare('SELECT status FROM generation_submissions WHERE id = ?').bind(sub.id),
  ]);
  if (accepted?.meta.changes) {
    await bucket
      .delete(sub.meta_key ? [sub.object_key, sub.meta_key] : [sub.object_key])
      .catch((error: unknown) => console.error('generation cleanup:', sub.id, error));
  }
  const status = result?.results[0]?.status;
  if (status === 'pending') throw new Error('Generation job changed during publication');
  return status === 'accepted' ? 'accepted' : 'superseded';
}

export async function pruneArtifactStaging(env: Env, olderThan: number, limit: number) {
  // The upload reaper rejects long-pending submissions before this age. A
  // rejected, superseded, or deleted submission cannot publish its copy.
  const { results } = await env.DB.prepare(
    `SELECT p.submission_id, p.object_key, p.meta_key FROM generation_artifact_staging p
     WHERE p.created_at < ?
       AND NOT EXISTS (SELECT 1 FROM generation_submissions x WHERE x.id = p.submission_id AND x.status = 'pending')
       AND NOT EXISTS (SELECT 1 FROM generation_artifacts a JOIN generation_jobs j ON j.id = a.job_id
         WHERE a.submission_id = p.submission_id AND j.status = 'accepted')
     ORDER BY p.created_at LIMIT ?`,
  )
    .bind(olderThan, limit)
    .all<{ submission_id: string; object_key: string; meta_key: string | null }>();
  if (!results.length) return;
  await env.GENERATED!.delete(
    results.flatMap((r) => (r.meta_key ? [r.object_key, r.meta_key] : [r.object_key])),
  );
  await env.DB.prepare(
    'DELETE FROM generation_artifact_staging WHERE submission_id IN (SELECT value FROM json_each(?))',
  )
    .bind(JSON.stringify(results.map((r) => r.submission_id)))
    .run();
}
