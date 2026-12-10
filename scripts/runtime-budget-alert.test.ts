import { describe, expect, it, vi } from 'vitest';
import { classifyRuntimeBudget, monitorRuntimeBudget } from './runtime-budget-alert.mjs';

const now = Date.UTC(2026, 11, 10, 16),
  day = Math.floor(now / 86_400_000);
const status = (used = 4) => ({
  enabled: true,
  day,
  limit: 8,
  used,
  remaining: 8 - used,
  resetsAt: (day + 1) * 86_400_000,
});
function setup(
  body: unknown = status(),
  existing?: Record<string, unknown>,
  comments: Record<string, unknown>[] = [],
) {
  const issues = {
    listForRepo: vi.fn(async () => ({ data: existing ? [existing] : [] })),
    getLabel: vi.fn(async () => ({ data: {} })),
    createLabel: vi.fn(async () => ({ data: {} })),
    create: vi.fn(async () => ({ data: { number: 12 } })),
    listComments: vi.fn(async () => ({ data: comments })),
    createComment: vi.fn(async () => ({ data: {} })),
    update: vi.fn(async () => ({ data: {} })),
  };
  const core = {
    getIDToken: vi.fn(async () => 'masked-test-oidc-value'),
    setSecret: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    setFailed: vi.fn(),
  };
  const context = {
    repo: { owner: 'freeappstore-online', repo: 'platform' },
    serverUrl: 'https://github.com',
    runId: 963,
  };
  const fetchImpl = vi.fn(async () => Response.json(body));
  return {
    issues,
    core,
    fetchImpl,
    run: () =>
      monitorRuntimeBudget({ github: { rest: { issues } }, context, core, fetchImpl, now }),
  };
}
const existing = {
  title: 'Live app runtime budget alert',
  number: 12,
  comments: 1,
  created_at: new Date(now).toISOString(),
  body: '',
};
describe('runtime operational budget alerts', () => {
  it('classifies exact50/75/100 percent thresholds and rejects unknown or malformed counters', () => {
    for (const [used, threshold] of [
      [3, 0],
      [4, 50],
      [6, 75],
      [8, 100],
    ])
      expect(classifyRuntimeBudget(status(used), now).threshold).toBe(threshold);
    for (const value of [
      null,
      {},
      { ...status(), used: null },
      { ...status(), remaining: -100 },
      { ...status(), day: day - 1 },
    ])
      expect(() => classifyRuntimeBudget(value, now)).toThrow('invalid_budget_status');
  });
  it('posts to the platform feature issue with only metadata and a masked OIDC token', async () => {
    const s = setup();
    await s.run();
    expect(s.core.getIDToken).toHaveBeenCalledWith('freeappstore-runtime-budget');
    expect(s.core.setSecret).toHaveBeenCalledWith('masked-test-oidc-value');
    const issue = s.issues.create.mock.calls[0]![0] as any;
    expect(issue).toMatchObject({
      owner: 'freeappstore-online',
      repo: 'platform',
      labels: ['runtime-budget'],
    });
    expect(issue.body).toContain('4/8');
    expect(issue.body).toContain('50%');
    expect(issue.body).not.toContain('masked-test-oidc-value');
    expect(s.core.warning).toHaveBeenCalled();
    expect(s.core.setFailed).not.toHaveBeenCalled();
  });
  it('suppresses a repeated threshold for the same UTC day, but reports a higher threshold', async () => {
    const comment = {
      body: `<!-- runtime-budget:threshold:${day}:50 -->`,
      created_at: new Date(now).toISOString(),
    };
    const same = setup(status(), existing, [comment]);
    await same.run();
    expect(same.issues.createComment).not.toHaveBeenCalled();
    const higher = setup(status(6), existing, [comment]);
    await higher.run();
    expect(higher.issues.createComment).toHaveBeenCalledOnce();
  });
  it('treats hard-cap exhaustion as an operational failure and reports unavailable counters without leaking errors', async () => {
    const cap = setup(status(8));
    await cap.run();
    expect(cap.core.setFailed).toHaveBeenCalled();
    const unknown = setup();
    unknown.fetchImpl.mockRejectedValueOnce(
      new Error('Authorization: masked-test-oidc-value private-content'),
    );
    await unknown.run();
    const body = (unknown.issues.create.mock.calls[0]![0] as any).body;
    expect(body).toContain('unknown');
    expect(body).not.toContain('private-content');
    expect(body).not.toContain('masked-test-oidc-value');
    expect(unknown.core.setFailed).toHaveBeenCalled();
  });
  it('deduplicates unavailability using the latest matching notice, then repeats only after six hours', async () => {
    const marker = `<!-- runtime-budget:unavailable:${day}:budget_monitor_unavailable -->`;
    const old = { body: marker, created_at: new Date(now - 7 * 3600_000).toISOString() };
    const recent = { body: marker, created_at: new Date(now - 15 * 60_000).toISOString() };
    const suppressed = setup(status(), { ...existing, created_at: old.created_at }, [old, recent]);
    suppressed.fetchImpl.mockRejectedValueOnce(new Error('network'));
    await suppressed.run();
    expect(suppressed.issues.createComment).not.toHaveBeenCalled();
    const repeated = setup(status(), { ...existing, created_at: old.created_at }, [old]);
    repeated.fetchImpl.mockRejectedValueOnce(new Error('network'));
    await repeated.run();
    expect(repeated.issues.createComment).toHaveBeenCalledOnce();
  });
  it('closes a previous alert after reset or disable without recording an idle heartbeat', async () => {
    for (const body of [status(0), { ...status(), enabled: false, used: null, remaining: null }]) {
      const s = setup(body, existing);
      await s.run();
      expect(s.issues.createComment).toHaveBeenCalledOnce();
      expect(s.issues.update).toHaveBeenCalledWith(expect.objectContaining({ state: 'closed' }));
      expect(s.issues.create).not.toHaveBeenCalled();
    }
  });
});
