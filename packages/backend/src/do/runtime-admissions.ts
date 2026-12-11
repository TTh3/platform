import {
  RUNTIME_LIMITS,
  RUNTIME_SESSION_RE,
  runtimeLeaseMs,
} from '../../../sdk/src/runtime-protocol.js';

interface Admission {
  id: string;
  ticketExpiresAt: number;
  leaseUntil: number;
}
interface Budget {
  day: number;
  count: number;
  /** Limit used to calculate threshold events; absent in older stored budgets. */
  limit?: number;
  admissions: Admission[];
  /** Bitmask: threshold lifecycle events were emitted, with no app/user data. */
  thresholds: number;
}
interface BudgetEnv {
  RUNTIME_ENABLED?: string;
  RUNTIME_DAILY_ADMISSIONS?: string;
}
const DAY = 86_400_000;
const key = 'dailyBudget';
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (error: string, status: number) => json({ error, admitted: false }, status);

/** A single feature-wide admission budget. No identity, content or per-call writes. */
export class RuntimeAdmissions {
  constructor(
    private state: DurableObjectState,
    private env: BudgetEnv,
  ) {}

  private limit(): number | null {
    const configured = this.env.RUNTIME_DAILY_ADMISSIONS;
    if (!configured || !/^[0-9]{1,4}$/.test(configured)) return null;
    const limit = Number(configured);
    return Number.isInteger(limit) && limit >= 1 && limit <= 1024 ? limit : null;
  }
  async fetch(request: Request): Promise<Response> {
    if (this.env.RUNTIME_ENABLED !== '1') return fail('runtime_disabled', 503);
    const limit = this.limit();
    if (!limit) return fail('runtime_budget_configuration_invalid', 503);
    const path = new URL(request.url).pathname;
    // Binding-only status; the separate operator route verifies exact GitHub
    // workflow OIDC and returns only an aggregate metadata allowlist.
    if (request.method === 'GET' && path === '/status') {
      const day = Math.floor(Date.now() / DAY);
      const budget = await this.state.storage.get<Budget>(key);
      const used = budget?.day === day ? budget.count : 0;
      return json({
        enabled: true,
        day,
        limit,
        used,
        remaining: Math.max(0, limit - used),
        resetsAt: (day + 1) * DAY,
        thresholds: budget?.day === day && budget.limit === limit ? budget.thresholds : 0,
      });
    }
    if (request.method !== 'POST' || path !== '/reserve')
      return fail('unknown_budget_operation', 404);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > 256) return fail('invalid_reservation', 400);
    let body: { sessionId?: unknown; ticketExpiresAt?: unknown; mode?: unknown };
    try {
      body = JSON.parse(raw);
    } catch {
      return fail('invalid_reservation', 400);
    }
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((k) => k !== 'sessionId' && k !== 'ticketExpiresAt' && k !== 'mode') ||
      (body.mode !== undefined && body.mode !== 'while-open') ||
      typeof body.sessionId !== 'string' ||
      !RUNTIME_SESSION_RE.test(body.sessionId) ||
      typeof body.ticketExpiresAt !== 'number' ||
      !Number.isFinite(body.ticketExpiresAt) ||
      body.ticketExpiresAt <= Date.now() ||
      body.ticketExpiresAt > Date.now() + RUNTIME_LIMITS.ticketSeconds * 1000
    )
      return fail('invalid_reservation', 400);
    const id = body.sessionId,
      ticketExpiresAt = body.ticketExpiresAt;
    return this.state.blockConcurrencyWhile(async () => {
      const now = Date.now(),
        day = Math.floor(now / DAY);
      if (ticketExpiresAt <= now) return fail('invalid_reservation', 400);
      const stored = await this.state.storage.get<Budget>(key);
      const admissions = (stored?.admissions ?? []).filter((a) => a.ticketExpiresAt > now);
      const existing = admissions.find((a) => a.id === id);
      if (existing)
        return existing.leaseUntil > now
          ? json({ admitted: true, leaseUntil: existing.leaseUntil, duplicate: true })
          : fail('runtime_budget_expired_reactivate', 409);
      const used = stored?.day === day ? stored.count : 0;
      if (!Number.isInteger(used) || used < 0 || used >= limit)
        return json(
          { error: 'global_daily_activation_limit', admitted: false, resetsAt: (day + 1) * DAY },
          429,
        );
      // Crossing UTC midnight cannot spend two days' admission quotas on one
      // day's tool work. A near-midnight session has an explicitly shorter lease.
      const leaseUntil = Math.min(
        now + runtimeLeaseMs(body.mode === 'while-open' ? body.mode : undefined),
        (day + 1) * DAY,
      );
      const count = used + 1;
      let thresholds = stored?.day === day && stored.limit === limit ? stored.thresholds : 0;
      const events: number[] = [];
      for (const [index, percent] of [50, 75, 100].entries()) {
        const bit = 1 << index;
        if (!(thresholds & bit) && count * 100 >= limit * percent) {
          thresholds |= bit;
          events.push(percent);
        }
      }
      if (stored?.day !== day)
        await this.state.storage.setAlarm((day + 1) * DAY + RUNTIME_LIMITS.ticketSeconds * 1000);
      await this.state.storage.put(key, {
        day,
        count,
        limit,
        admissions: [...admissions, { id, ticketExpiresAt, leaseUntil }],
        thresholds,
      } satisfies Budget);
      // Three fixed lifecycle events/day at most; no sessions, users or content.
      for (const percent of events)
        console.info('runtime_admission_budget_threshold', { day, percent, used: count, limit });
      return json({ admitted: true, leaseUntil, remaining: limit - count });
    });
  }
  async alarm(): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      const budget = await this.state.storage.get<Budget>(key);
      const day = Math.floor(Date.now() / DAY);
      if (budget && budget.day >= day) {
        const next = (budget.day + 1) * DAY + RUNTIME_LIMITS.ticketSeconds * 1000;
        if ((await this.state.storage.getAlarm()) !== next) await this.state.storage.setAlarm(next);
        return;
      }
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
    });
  }
}
