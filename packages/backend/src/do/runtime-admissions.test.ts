import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_AVAILABILITY_LIMITS, RUNTIME_LIMITS } from '../../../sdk/src/runtime-protocol.js';
import { RuntimeAdmissions } from './runtime-admissions.js';

const DAY = 86_400_000;
function setup() {
  const records = new Map<string, any>();
  let alarmAt: number | null = null,
    pending: Promise<unknown> = Promise.resolve();
  const storage = {
    get: vi.fn(async (key: string) => structuredClone(records.get(key))),
    put: vi.fn(async (key: string, value: unknown) => {
      records.set(key, structuredClone(value));
    }),
    setAlarm: vi.fn(async (at: number) => {
      alarmAt = at;
    }),
    getAlarm: vi.fn(async () => alarmAt),
    deleteAlarm: vi.fn(async () => {
      alarmAt = null;
    }),
    deleteAll: vi.fn(async () => {
      records.clear();
    }),
  };
  const state = {
    storage,
    blockConcurrencyWhile(f: () => Promise<unknown>) {
      const run = pending.then(f);
      pending = run.catch(() => {});
      return run;
    },
  };
  const env = { RUNTIME_ENABLED: '1', RUNTIME_DAILY_ADMISSIONS: '8' };
  let budget = new RuntimeAdmissions(state as never, env);
  const reserve = (
    sessionId = crypto.randomUUID(),
    ticketExpiresAt = Date.now() + RUNTIME_LIMITS.ticketSeconds * 1000,
    mode?: string,
  ) =>
    budget.fetch(
      new Request('https://budget/reserve', {
        method: 'POST',
        body: JSON.stringify({ sessionId, ticketExpiresAt, ...(mode ? { mode } : {}) }),
      }),
    );
  return {
    env,
    records,
    storage,
    reserve,
    status: () => budget.fetch(new Request('https://budget/status')),
    alarm: () => budget.alarm(),
    alarmAt: () => alarmAt,
    rehydrate() {
      budget = new RuntimeAdmissions(state as never, env);
    },
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe('feature-wide runtime admission budget', () => {
  it('atomically admits only eight of32 simultaneous requests and emits only three content-free threshold events', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(DAY * 10);
    const events = vi.spyOn(console, 'info').mockImplementation(() => {});
    const r = setup();
    const responses = await Promise.all(Array.from({ length: 32 }, () => r.reserve()));
    expect(responses.filter((x) => x.status === 200)).toHaveLength(8);
    expect(responses.filter((x) => x.status === 429)).toHaveLength(24);
    expect(await responses.find((x) => x.status === 429)!.json()).toMatchObject({
      error: 'global_daily_activation_limit',
      admitted: false,
    });
    expect(r.storage.put).toHaveBeenCalledTimes(8);
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
    expect(events.mock.calls.map(([, data]) => data.percent)).toEqual([50, 75, 100]);
    expect(
      events.mock.calls.every(
        ([name, data]) =>
          name === 'runtime_admission_budget_threshold' &&
          Object.keys(data).every((key) => ['day', 'percent', 'used', 'limit'].includes(key)),
      ),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    r.rehydrate();
    expect(await (await r.status()).json()).toMatchObject({
      limit: 8,
      used: 8,
      remaining: 0,
      thresholds: 7,
    });
    await r.reserve();
    expect(events).toHaveBeenCalledTimes(3);
    expect(r.storage.put).toHaveBeenCalledTimes(8);
  });
  it('reserves one slot once for retries and preserves the counter across hibernation', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const r = setup(),
      id = crypto.randomUUID();
    const first = (await (await r.reserve(id)).json()) as any;
    r.rehydrate();
    const duplicate = (await (await r.reserve(id)).json()) as any;
    expect(duplicate).toMatchObject({
      admitted: true,
      duplicate: true,
      leaseUntil: first.leaseUntil,
    });
    expect(r.records.get('dailyBudget').count).toBe(1);
    expect(r.storage.put).toHaveBeenCalledTimes(1);
    const record = r.records.get('dailyBudget');
    expect(Object.keys(record).sort()).toEqual([
      'admissions',
      'count',
      'day',
      'limit',
      'thresholds',
    ]);
    expect(Object.keys(record.admissions[0]).sort()).toEqual([
      'id',
      'leaseUntil',
      'ticketExpiresAt',
    ]);
  });
  it('raises the configured cap without resetting usage and recalculates threshold events', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(DAY * 10);
    const events = vi.spyOn(console, 'info').mockImplementation(() => {});
    const r = setup();
    for (let i = 0; i < 8; i++) await r.reserve();
    expect((await r.reserve()).status).toBe(429);
    // An already deployed budget has no recorded threshold limit.
    delete r.records.get('dailyBudget').limit;
    r.env.RUNTIME_DAILY_ADMISSIONS = '50';
    r.rehydrate();
    expect(await (await r.status()).json()).toMatchObject({
      limit: 50,
      used: 8,
      remaining: 42,
      thresholds: 0,
    });
    events.mockClear();
    for (let i = 8; i < 50; i++) expect((await r.reserve()).status).toBe(200);
    expect((await r.reserve()).status).toBe(429);
    expect(events.mock.calls.map(([, data]) => data.percent)).toEqual([50, 75, 100]);
    expect(await (await r.status()).json()).toMatchObject({
      limit: 50,
      used: 50,
      remaining: 0,
      thresholds: 7,
    });
  });
  it('admits an explicitly requested finite while-open lease with the same daily charge and rejects unknown modes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(DAY * 10);
    const r = setup();
    expect(
      await (await r.reserve(crypto.randomUUID(), Date.now() + 30_000, 'while-open')).json(),
    ).toMatchObject({
      admitted: true,
      leaseUntil: Date.now() + RUNTIME_AVAILABILITY_LIMITS.leaseMs,
      remaining: 7,
    });
    expect(r.records.get('dailyBudget').count).toBe(1);
    expect((await r.reserve(crypto.randomUUID(), Date.now() + 30_000, 'forever')).status).toBe(400);
    expect(r.records.get('dailyBudget').count).toBe(1);
  });
  it('fails closed for disabled, missing, zero or malformed configuration without reading/writing storage', async () => {
    const r = setup();
    r.env.RUNTIME_ENABLED = '0';
    expect((await r.reserve()).status).toBe(503);
    r.env.RUNTIME_ENABLED = '1';
    for (const value of ['', '0', '-1', '8.5', '1025', 'Infinity', 'NaN', '8suffix']) {
      r.env.RUNTIME_DAILY_ADMISSIONS = value;
      expect((await r.reserve()).status).toBe(503);
    }
    expect(r.storage.get).not.toHaveBeenCalled();
    expect(r.storage.put).not.toHaveBeenCalled();
    expect(r.storage.setAlarm).not.toHaveBeenCalled();
  });
  it('clamps lease at UTC midnight, retains previous-day retry identity during ticket grace and starts a fresh budget', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(DAY * 11 - 1000);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const r = setup(),
      id = crypto.randomUUID();
    expect(await (await r.reserve(id)).json()).toMatchObject({
      admitted: true,
      leaseUntil: DAY * 11,
    });
    vi.setSystemTime(DAY * 11 + 1000);
    r.rehydrate();
    expect((await r.reserve(id)).status).toBe(409);
    expect(await (await r.reserve()).json()).toMatchObject({ admitted: true, remaining: 7 });
    expect(r.records.get('dailyBudget').day).toBe(11);
    expect(r.records.get('dailyBudget').count).toBe(1);
    await r.alarm();
    expect(r.records.get('dailyBudget').count).toBe(1);
    expect(r.storage.deleteAll).not.toHaveBeenCalled();
    expect(r.alarmAt()).toBe(DAY * 12 + RUNTIME_LIMITS.ticketSeconds * 1000);
  });
  it('releases quota storage with one daily cleanup and never reschedules an empty idle budget', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(DAY * 10);
    const r = setup();
    await r.reserve();
    expect(r.alarmAt()).toBe(DAY * 11 + RUNTIME_LIMITS.ticketSeconds * 1000);
    vi.setSystemTime(DAY * 11 + RUNTIME_LIMITS.ticketSeconds * 1000);
    await r.alarm();
    expect(r.records.size).toBe(0);
    expect(r.alarmAt()).toBeNull();
    expect(r.storage.deleteAll).toHaveBeenCalledOnce();
    await r.alarm();
    expect(r.storage.setAlarm).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
