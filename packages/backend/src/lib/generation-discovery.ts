import { FAS_APP_ROWS } from './apps.js';
import { approvedModel } from './generation-models.js';

/** Extended discovery for native app selection; eligibility stays the claim route's predicate. */
export async function generationDiscovery(
  db: D1Database,
  user: string,
  now: number,
  eligibleSql: string,
  appId: string | null,
) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.app_id, a.oneliner, s.kind, s.model, s.model_version, s.params,
              s.formats, s.max_bytes, s.language,
              COUNT(j.id) AS total,
              SUM(CASE WHEN j.status = 'accepted' OR EXISTS (
                SELECT 1 FROM speech_generation_jobs sg JOIN speech_clips sc ON sc.id = sg.clip_id
                WHERE sg.job_id = j.id AND sc.rendition_id IS NOT NULL
              ) THEN 1 ELSE 0 END) AS accepted,
              SUM(CASE WHEN ${eligibleSql} THEN 1 ELSE 0 END) AS eligible,
              EXISTS (SELECT 1 FROM generation_blocks b WHERE b.app_id = s.app_id AND b.user_id = ?1) AS blocked
       FROM generation_sets s JOIN apps a ON a.id = s.app_id AND ${FAS_APP_ROWS}
       LEFT JOIN generation_jobs j ON j.set_id = s.id
       WHERE (?3 IS NULL OR s.app_id = ?3)
       GROUP BY s.id ORDER BY s.app_id, s.created_at, s.id`,
    )
    .bind(user, now, appId)
    .all<{
      id: string;
      app_id: string;
      oneliner: string | null;
      kind: string;
      model: string;
      model_version: string;
      params: string;
      formats: string;
      max_bytes: number;
      language: string | null;
      total: number;
      accepted: number;
      eligible: number;
      blocked: number;
    }>();
  type Counts = { total: number; accepted: number; unfinished: number; eligible: number };
  type App = {
    appId: string;
    oneliner: string | null;
    counts: Counts;
    blocked: boolean;
    sets: Array<{
      setId: string;
      kind: string;
      model: string;
      modelVersion: string;
      params: Record<string, unknown>;
      formats: string[];
      maxBytes: number;
      language: string | null;
      catalogue: ReturnType<typeof approvedModel> | null;
      open: number;
    }>;
  };
  const apps = new Map<string, App>();
  for (const row of results) {
    let app = apps.get(row.app_id);
    if (!app) {
      app = {
        appId: row.app_id,
        oneliner: row.oneliner,
        counts: { total: 0, accepted: 0, unfinished: 0, eligible: 0 },
        blocked: !!row.blocked,
        sets: [],
      };
      apps.set(row.app_id, app);
    }
    app.counts.total += row.total;
    app.counts.accepted += row.accepted;
    app.counts.unfinished += row.total - row.accepted;
    app.counts.eligible += row.eligible;
    app.sets.push({
      setId: row.id,
      kind: row.kind,
      model: row.model,
      modelVersion: row.model_version,
      params: JSON.parse(row.params),
      formats: JSON.parse(row.formats),
      maxBytes: row.max_bytes,
      language: row.language,
      catalogue: approvedModel(row.model, row.model_version) ?? null,
      open: row.eligible,
    });
  }
  return { apps: [...apps.values()] };
}
