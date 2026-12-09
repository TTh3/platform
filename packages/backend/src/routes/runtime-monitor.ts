import { Hono } from 'hono';
import { verifyGithubOidc } from '../lib/github-oidc.js';
import type { Env } from '../types.js';
import { APP_ORG_ID } from './deploy.js';
import { PLATFORM_REPO_ID } from './fleet-audit.js';

export const RUNTIME_BUDGET_AUDIENCE = 'freeappstore-runtime-budget';
export const RUNTIME_BUDGET_WORKFLOW_REF =
  'freeappstore-online/platform/.github/workflows/runtime-budget-monitor.yml@refs/heads/main';
const DAY = 86_400_000;
const events = new Set(['schedule', 'workflow_dispatch']);
export const runtimeMonitorRoutes = new Hono<{ Bindings: Env }>();

/** Keyless operator read: aggregate budget metadata only, never a FAS session. */
runtimeMonitorRoutes.get('/runtime-monitor/budget', async (c) => {
  c.header('Cache-Control', 'no-store');
  const token = c.req.header('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return c.json({ error: 'missing_token' }, 401);
  let claims: Awaited<ReturnType<typeof verifyGithubOidc>>;
  try {
    claims = await verifyGithubOidc(token, { audience: RUNTIME_BUDGET_AUDIENCE });
  } catch {
    return c.json({ error: 'invalid_monitor_token' }, 403);
  }
  if (
    claims.repository_owner_id !== APP_ORG_ID ||
    claims.repository_id !== PLATFORM_REPO_ID ||
    claims.ref !== 'refs/heads/main' ||
    claims.workflow_ref !== RUNTIME_BUDGET_WORKFLOW_REF ||
    (claims.job_workflow_ref !== undefined &&
      claims.job_workflow_ref !== RUNTIME_BUDGET_WORKFLOW_REF) ||
    !events.has(claims.event_name ?? '')
  )
    return c.json({ error: 'wrong_monitor_identity' }, 403);
  if (
    c.env.RUNTIME_RATE &&
    !(await c.env.RUNTIME_RATE.limit({ key: 'runtime-budget-monitor' })).success
  )
    return c.json({ error: 'monitor_rate_limited' }, 429);
  const configured = c.env.RUNTIME_DAILY_ADMISSIONS;
  const limit = configured && /^[0-9]{1,4}$/.test(configured) ? Number(configured) : 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1024)
    return c.json({ error: 'invalid_budget_configuration' }, 503);
  const day = Math.floor(Date.now() / DAY),
    resetsAt = (day + 1) * DAY;
  // An inactive feature needs no DO read/wake just to report that it is off.
  // Nulls explicitly mean unobserved counters, not a measured zero.
  if (c.env.RUNTIME_ENABLED !== '1')
    return c.json({
      enabled: false,
      day,
      limit,
      used: null,
      remaining: null,
      resetsAt,
      thresholds: null,
    });
  if (!c.env.RUNTIME_ADMISSIONS) return c.json({ error: 'budget_unavailable' }, 503);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await c.env.RUNTIME_ADMISSIONS.get(
      c.env.RUNTIME_ADMISSIONS.idFromName('global'),
    ).fetch(
      new Request('https://runtime-admissions.internal/status', { signal: controller.signal }),
    );
    const data = (await response.json()) as Record<string, unknown>;
    if (
      !response.ok ||
      data.enabled !== true ||
      data.day !== day ||
      data.limit !== limit ||
      data.resetsAt !== resetsAt ||
      typeof data.used !== 'number' ||
      !Number.isInteger(data.used) ||
      data.used < 0 ||
      data.used > 1024 ||
      typeof data.thresholds !== 'number' ||
      !Number.isInteger(data.thresholds) ||
      data.thresholds < 0 ||
      data.thresholds > 7
    )
      return c.json({ error: 'invalid_budget_status' }, 503);
    return c.json({
      enabled: true,
      day,
      limit,
      used: data.used,
      remaining: Math.max(0, limit - data.used),
      resetsAt,
      thresholds: data.thresholds,
    });
  } catch {
    return c.json({ error: 'budget_unavailable' }, 503);
  } finally {
    clearTimeout(timeout);
  }
});
