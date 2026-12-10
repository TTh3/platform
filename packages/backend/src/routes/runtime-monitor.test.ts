import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { _resetJwksCache } from '../lib/github-oidc.js';
import { signSession } from '../lib/session.js';
import { APP_ORG_ID } from './deploy.js';
import { PLATFORM_REPO_ID } from './fleet-audit.js';
import { RUNTIME_BUDGET_AUDIENCE, RUNTIME_BUDGET_WORKFLOW_REF } from './runtime-monitor.js';

const issuer = 'https://token.actions.githubusercontent.com';
let privateKey: CryptoKey, otherKey: CryptoKey, jwk: JsonWebKey & { kid: string };
const encode = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
beforeAll(async () => {
  const algorithm = {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  };
  const pair = (await crypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  privateKey = pair.privateKey;
  otherKey = (
    (await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])) as CryptoKeyPair
  ).privateKey;
  jwk = {
    ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey),
    kid: 'runtime-monitor-test',
  };
});
beforeEach(() => {
  _resetJwksCache();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ keys: [jwk] })),
  );
});
afterEach(() => vi.unstubAllGlobals());
async function token(overrides: Record<string, unknown> = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'RS256', kid: 'runtime-monitor-test' });
  const body = encode({
    iss: issuer,
    aud: RUNTIME_BUDGET_AUDIENCE,
    sub: 'repo:freeappstore-online/platform:ref:refs/heads/main',
    repository: 'freeappstore-online/platform',
    repository_owner: 'freeappstore-online',
    repository_id: PLATFORM_REPO_ID,
    repository_owner_id: APP_ORG_ID,
    workflow_ref: RUNTIME_BUDGET_WORKFLOW_REF,
    ref: 'refs/heads/main',
    event_name: 'workflow_dispatch',
    iat: now,
    nbf: now,
    exp: now + 300,
    ...overrides,
  });
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${body}`),
  );
  return `${header}.${body}.${btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')}`;
}
function setup(enabled = '0') {
  const day = Math.floor(Date.now() / 86_400_000);
  const fetch = vi.fn(async (_request: Request) =>
    Response.json({
      enabled: true,
      day,
      limit: 8,
      used: 4,
      remaining: 4,
      thresholds: 1,
      resetsAt: (day + 1) * 86_400_000,
      users: ['must-not-return'],
      admissions: ['must-not-return'],
    }),
  );
  const env = {
    RUNTIME_ENABLED: enabled,
    RUNTIME_DAILY_ADMISSIONS: '8',
    RUNTIME_ADMISSIONS: {
      idFromName: vi.fn((name: string) => name),
      get: vi.fn(() => ({ fetch })),
    },
    SESSION_SIGNING_KEY: 'runtime-monitor-signing-key'.repeat(4),
  };
  const get = (credential?: string) =>
    app.request(
      '/v1/runtime-monitor/budget',
      credential ? { headers: { Authorization: `Bearer ${credential}` } } : {},
      env as never,
    );
  return { env, fetch, get };
}
describe('protected runtime budget monitor', () => {
  it('accepts the exact keyless scheduled/manual workflow while disabled without waking any budget object', async () => {
    const s = setup();
    for (const event_name of ['schedule', 'workflow_dispatch']) {
      const response = await s.get(await token({ event_name }));
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toMatchObject({
        enabled: false,
        limit: 8,
        used: null,
        remaining: null,
        thresholds: null,
      });
    }
    expect(s.fetch).not.toHaveBeenCalled();
    expect(s.env.RUNTIME_ADMISSIONS.idFromName).not.toHaveBeenCalled();
  });
  it('returns only the fixed aggregate allowlist and never forwards an OIDC token to the object', async () => {
    const s = setup('1'),
      response = await s.get(await token());
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'day',
      'enabled',
      'limit',
      'remaining',
      'resetsAt',
      'thresholds',
      'used',
    ]);
    expect(body).toMatchObject({ used: 4, limit: 8, remaining: 4 });
    expect(JSON.stringify(body)).not.toContain('must-not-return');
    expect(s.env.RUNTIME_ADMISSIONS.idFromName).toHaveBeenCalledWith('global');
    const forwarded = s.fetch.mock.calls[0]![0] as Request;
    expect(new URL(forwarded.url).pathname).toBe('/status');
    expect(forwarded.headers.get('Authorization')).toBeNull();
  });
  it.each([
    { repository_id: '1' },
    { repository_owner_id: '1' },
    { ref: 'refs/heads/feature' },
    { event_name: 'pull_request' },
    { event_name: 'push' },
    { workflow_ref: undefined },
    { workflow_ref: RUNTIME_BUDGET_WORKFLOW_REF.replace('main', 'other') },
    { job_workflow_ref: 'untrusted/reusable/.github/workflows/run.yml@refs/heads/main' },
  ])('denies unrelated workflow identity %j before observing the budget', async (claims) => {
    const s = setup('1');
    expect((await s.get(await token(claims))).status).toBe(403);
    expect(s.fetch).not.toHaveBeenCalled();
  });
  it('rejects FAS sessions, missing/expired tokens, wrong audience and signature', async () => {
    const s = setup('1');
    expect((await s.get()).status).toBe(401);
    for (const credential of [
      'bad.jwt.value',
      await signSession('gh:1', s.env.SESSION_SIGNING_KEY, { aud: 'console' }),
      await token({ aud: 'freeappstore-fleet-audit' }),
      await token({ exp: 1 }),
      await token({}, otherKey),
    ])
      expect((await s.get(credential)).status).toBe(403);
    expect(s.fetch).not.toHaveBeenCalled();
  });
  it('fails closed when enabled status/configuration is unavailable rather than inventing zero usage', async () => {
    const s = setup('1');
    s.fetch.mockResolvedValueOnce(Response.json({ enabled: true, used: -1 }));
    expect((await s.get(await token())).status).toBe(503);
    s.env.RUNTIME_DAILY_ADMISSIONS = 'bad';
    expect((await s.get(await token())).status).toBe(503);
    expect(s.fetch).toHaveBeenCalledTimes(1);
  });
});
