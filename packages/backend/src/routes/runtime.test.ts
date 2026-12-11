import { describe, expect, it } from 'vitest';
import { RUNTIME_AVAILABILITY_LIMITS, RUNTIME_LIMITS } from '../../../sdk/src/runtime-protocol.js';
import { app } from '../index.js';
import { signPayload, signSession, verifyPayload } from '../lib/session.js';

const KEY = 'runtime-test-key'.repeat(6);
const tools = [
  {
    name: 'read',
    description: 'Read pantry',
    inputSchema: { type: 'object', additionalProperties: false },
    readOnly: true,
    destructive: false,
  },
];
function setup() {
  const state = { validAfter: 0, deleteOnFetch: false, deleted: false };
  const requests: Request[] = [],
    names: string[] = [];
  const env = {
    RUNTIME_ENABLED: '1',
    SESSION_SIGNING_KEY: KEY,
    DB: {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            bound = args;
            return stmt;
          },
          async first() {
            if (sql.includes('FROM users'))
              return state.deleted
                ? null
                : {
                    id: bound[0],
                    github_login: bound[0],
                    avatar_url: null,
                    sessions_valid_after: state.validAfter,
                  };
            return bound[0] === 'missing' ? null : { ok: 1 };
          },
        };
        return stmt;
      },
    },
    APP_RUNTIME: {
      idFromName(name: string) {
        names.push(name);
        return name;
      },
      get() {
        return {
          fetch(request: Request) {
            requests.push(request);
            if (state.deleteOnFetch) state.deleted = true;
            return Response.json({ ok: true });
          },
        };
      },
    },
  };
  return { env, requests, names, state };
}
async function bearer(aud = 'pantry', uid = 'u1') {
  return `Bearer ${await signSession(uid, KEY, { aud })}`;
}
async function issue(
  s: ReturnType<typeof setup>,
  aud = 'pantry',
  appId = 'pantry',
  body: unknown = { label: 'Phone', tools },
) {
  return app.request(
    `/v1/apps/${appId}/runtime/ticket`,
    {
      method: 'POST',
      headers: { Authorization: await bearer(aud), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    s.env as never,
  );
}
describe('hosted app runtime routes', () => {
  it('stays disabled by default and never reaches auth or relay', async () => {
    const s = setup();
    s.env.RUNTIME_ENABLED = '0';
    for (const path of [
      '/v1/runtime/apps',
      '/v1/apps/pantry/runtime',
      '/v1/apps/pantry/runtime/ticket',
    ]) {
      const r = await app.request(
        path,
        { method: path.endsWith('ticket') ? 'POST' : 'GET' },
        s.env as never,
      );
      expect(r.status).toBe(503);
    }
    expect(s.requests).toHaveLength(0);
  });
  it('requires exact app audience and an existing app; rejects invalid schema/flags', async () => {
    const s = setup();
    for (const aud of ['console', 'another']) expect((await issue(s, aud)).status).toBe(403);
    expect((await issue(s, 'missing', 'missing')).status).toBe(404);
    for (const invalid of [
      [],
      [{ ...tools[0], readOnly: true, destructive: true }],
      [{ ...tools[0], inputSchema: { type: 'object', pattern: 'unsafe' } }],
    ])
      expect((await issue(s, 'pantry', 'pantry', { tools: invalid })).status).toBe(400);
  });
  it('signs the while-open mode into the ticket and forwards only its finite authorization to the relay', async () => {
    const s = setup();
    const response = await issue(s, 'pantry', 'pantry', {
      label: 'Phone',
      tools,
      mode: 'while-open',
    });
    expect(response.status).toBe(200);
    const { ticket } = (await response.json()) as { ticket: string };
    const data = await verifyPayload<any>(ticket, KEY);
    expect(data.mode).toBe('while-open');
    expect(data.expiresAt).toBeGreaterThan(Date.now() + RUNTIME_LIMITS.leaseMs);
    expect(data.expiresAt).toBeLessThanOrEqual(Date.now() + RUNTIME_AVAILABILITY_LIMITS.leaseMs);
    const joined = await app.request(
      `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Upgrade: 'websocket' } },
      s.env as never,
    );
    expect(joined.status).toBe(200);
    expect(JSON.parse(s.requests[0]!.headers.get('X-Runtime-Metadata')!)).toMatchObject({
      mode: 'while-open',
    });
    expect((await issue(s, 'pantry', 'pantry', { tools, mode: 'forever' })).status).toBe(400);
  });
  it('binds a short signed ticket to account/app and sanitizes upgrade credentials', async () => {
    const s = setup(),
      r = await issue(s, 'pantry', 'pantry', { label: 'Phone 🍎', tools });
    expect(r.status).toBe(200);
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    const { ticket } = (await r.json()) as { ticket: string };
    const join = await app.request(
      `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(ticket)}`,
      {
        headers: {
          Upgrade: 'websocket',
          Origin: 'https://pantry.freeappstore.online',
          Authorization: 'Bearer do-not-forward',
          Cookie: 'secret=1',
        },
      },
      s.env as never,
    );
    expect(join.status).toBe(200);
    expect(s.names).toEqual(['u1']);
    const forwarded = s.requests[0]!;
    expect(forwarded.headers.get('Authorization')).toBeNull();
    expect(forwarded.headers.get('Cookie')).toBeNull();
    expect(new URL(forwarded.url).search).toBe('');
    expect(JSON.parse(forwarded.headers.get('X-Runtime-Metadata')!)).toMatchObject({
      appId: 'pantry',
      label: 'Phone 🍎',
      tools,
    });
    for (const origin of ['https://other.freeappstore.online', 'https://evil.example'])
      expect(
        (
          await app.request(
            `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(ticket)}`,
            { headers: { Upgrade: 'websocket', Origin: origin } },
            s.env as never,
          )
        ).status,
      ).toBe(403);
    expect(
      (
        await app.request(
          `/v1/apps/other/runtime?ticket=${encodeURIComponent(ticket)}`,
          { headers: { Upgrade: 'websocket' } },
          s.env as never,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request(
          `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(ticket)}x`,
          { headers: { Upgrade: 'websocket' } },
          s.env as never,
        )
      ).status,
    ).toBe(401);
  });
  it('signs only normalized app-browser details and never substitutes the connecting Console browser', async () => {
    const s = setup();
    const ua =
      'Mozilla/5.0 (Linux; Android 14; PrivateModel-XYZ) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36 EdgA/142.0';
    const issued = await app.request(
      '/v1/apps/pantry/runtime/ticket',
      {
        method: 'POST',
        headers: {
          Authorization: await bearer(),
          'Content-Type': 'application/json',
          'User-Agent': ua,
        },
        body: JSON.stringify({ tools, label: 'Phone' }),
      },
      s.env as never,
    );
    const { ticket } = (await issued.json()) as { ticket: string };
    const data = await verifyPayload<any>(ticket, KEY);
    expect(data.client).toEqual({ browser: 'Edge', os: 'Android', deviceType: 'phone' });
    expect(JSON.stringify(data)).not.toContain('PrivateModel-XYZ');
    const join = await app.request(
      `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Upgrade: 'websocket', 'User-Agent': 'Console-Safari-Mac' } },
      s.env as never,
    );
    expect(join.status).toBe(200);
    expect(JSON.parse(s.requests[0]!.headers.get('X-Runtime-Metadata')!).client).toEqual(
      data.client,
    );
    expect(s.requests[0]!.headers.get('User-Agent')).toBeNull();
    expect(
      (await issue(s, 'pantry', 'pantry', { tools, client: { browser: 'fake' } })).status,
    ).toBe(400);
    const invalid = await signPayload({ ...data, client: { ...data.client, userAgent: ua } }, KEY);
    expect(
      (
        await app.request(
          `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(invalid)}`,
          { headers: { Upgrade: 'websocket' } },
          s.env as never,
        )
      ).status,
    ).toBe(401);
    delete data.client;
    const legacy = await signPayload(data, KEY);
    expect(
      (
        await app.request(
          `/v1/apps/pantry/runtime?ticket=${encodeURIComponent(legacy)}`,
          { headers: { Upgrade: 'websocket' } },
          s.env as never,
        )
      ).status,
    ).toBe(200);
    expect(JSON.parse(s.requests[1]!.headers.get('X-Runtime-Metadata')!)).not.toHaveProperty(
      'client',
    );
  });
  it('uses console account authority for discovery/calls without app ownership', async () => {
    const s = setup();
    expect((await app.request('/v1/runtime/apps', {}, s.env as never)).status).toBe(401);
    expect(
      (
        await app.request(
          '/v1/runtime/apps',
          { headers: { Authorization: await bearer() } },
          s.env as never,
        )
      ).status,
    ).toBe(403);
    const auth = await bearer('console', 'ordinary-app-user');
    const r = await app.request(
      '/v1/runtime/apps?uid=forged',
      { headers: { Authorization: auth } },
      s.env as never,
    );
    expect(r.status).toBe(200);
    expect(s.names).toEqual(['ordinary-app-user']);
    const body = {
      app_id: 'pantry',
      session_id: crypto.randomUUID(),
      tool: 'read',
      args: {},
      permissions: ['app_read'],
    };
    expect(
      (
        await app.request(
          '/v1/runtime/call',
          { method: 'POST', headers: { Authorization: auth }, body: JSON.stringify(body) },
          s.env as never,
        )
      ).status,
    ).toBe(200);
    expect(await s.requests[1]!.json()).toEqual(body);
    expect(s.requests[1]!.headers.get('Authorization')).toBeNull();
    expect(s.requests[1]!.headers.get('X-Runtime-Valid-After')).toBe('0');
  });
  it('reserves Console control authority to the authenticated account and forwards exact POST controls', async () => {
    const s = setup();
    for (const method of ['GET', 'POST']) {
      const path = '/v1/runtime/control?uid=other';
      expect((await app.request(path, { method }, s.env as never)).status).toBe(401);
      expect(
        (
          await app.request(
            path,
            { method, headers: { Authorization: await bearer('pantry') } },
            s.env as never,
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(
            path,
            {
              method,
              headers: { Authorization: await bearer('console', 'owner') },
              ...(method === 'POST' ? { body: JSON.stringify({ action: 'pause_all' }) } : {}),
            },
            s.env as never,
          )
        ).status,
      ).toBe(200);
    }
    expect(s.names).toEqual(['owner', 'owner']);
    expect(s.requests.map((request) => new URL(request.url).pathname)).toEqual([
      '/control',
      '/control',
    ]);
    expect(await s.requests[1]!.json()).toEqual({ action: 'pause_all' });
    expect(s.requests[0]!.headers.get('Authorization')).toBeNull();
  });
  it('refuses successful call content if the account is deleted during the device wait', async () => {
    const s = setup();
    s.state.deleteOnFetch = true;
    const response = await app.request(
      '/v1/runtime/call',
      { method: 'POST', headers: { Authorization: await bearer('console') }, body: '{}' },
      s.env as never,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: 'session_revoked_during_call_check_state',
      outcome: 'unknown',
    });
  });
});
