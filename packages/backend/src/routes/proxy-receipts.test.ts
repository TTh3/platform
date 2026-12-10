import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../index.js';
import { CONNECTED_PROVIDERS, saveGrant } from '../lib/connected-provider.js';
import { dayKey } from '../lib/proxy-rate-limit.js';
import { signSession } from '../lib/session.js';
import { hasSqlite, sqliteD1 } from '../lib/sqlite-d1.testutil.js';

const signing = 'a'.repeat(64);
const kek = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
const attempt = '44ac1ad1-4f5e-4395-9981-915584c4c940';
const host = 'mcp.proagentstore.online';
afterEach(() => vi.unstubAllGlobals());

async function setup(connected = true) {
  const { db, d1 } = sqliteD1();
  const now = Date.now();
  db.prepare('INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)').run(
    'gh:1',
    1,
    'alice',
    now,
  );
  db.prepare('INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)').run(
    'gh:2',
    2,
    'bob',
    now,
  );
  db.prepare('INSERT INTO apps(id,owner_login,created_at) VALUES(?,?,?)').run(
    'chordbook',
    'alice',
    now,
  );
  db.prepare(`INSERT INTO app_proxy_allowlist(app_id,pattern,inject_kind,inject_name,secret_name,methods,created_at)
    VALUES('chordbook',?,'user_key','','','GET,POST',?)`).run(`https://${host}/`, now);
  if (connected)
    await saveGrant(
      d1,
      kek,
      { userId: 'gh:1', provider: 'proagentstore', appId: 'chordbook' },
      { access: 'PRIVATE_ACCESS', refresh: 'PRIVATE_REFRESH', expiresAt: now + 3600000 },
    );
  const env = {
    DB: d1,
    SESSION_SIGNING_KEY: signing,
    APP_SECRET_KEK: kek,
    FAS_OAUTH_CLIENT_SECRET: 'SECRET_SENTINEL',
  };
  const token = await signSession('gh:1', signing, { aud: 'chordbook' });
  const owner = await signSession('gh:1', signing, { aud: 'console' });
  const request = (path = '/v1/instances/self/tasks', init: RequestInit = {}) =>
    app.request(
      `/v1/apps/chordbook/proxy/${host}${path}`,
      {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          'X-FAS-Attempt-Id': attempt,
          ...Object.fromEntries(new Headers(init.headers)),
        },
      },
      env,
    );
  const read = (query = '') =>
    app.request(
      `/v1/apps/chordbook/logs?structured=1${query}`,
      { headers: { Authorization: `Bearer ${owner}` } },
      env,
    );
  return { db, d1, env, token, owner, request, read };
}

describe.skipIf(!hasSqlite)('connected proxy diagnostic receipts', () => {
  it('forwards only server-generated receipt and validated attempt after provider adoption', async () => {
    const s = await setup();
    const sent: Headers[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        sent.push(new Headers(init.headers));
        return new Response('ok', {
          headers: {
            'X-FAS-Request-Id': attempt,
            'X-FAS-Attempt-Id': 'UPSTREAM_PRIVATE_HINT',
            'X-FAS-Receipt-State': 'UPSTREAM_PRIVATE_STATE',
          },
        });
      }),
    );
    const provider = CONNECTED_PROVIDERS.proagentstore!;
    const enabled = provider.diagnosticHeaders;
    try {
      provider.diagnosticHeaders = true;
      const res = await s.request(undefined, {
        method: 'POST',
        body: '{}',
        headers: {
          'X-FAS-Request-Id': attempt,
          'X-FAS-Receipt-State': 'PRIVATE_SPOOF',
        },
      });
      expect(sent[0]!.get('X-FAS-Request-Id')).toBe(res.headers.get('X-FAS-Request-Id'));
      expect(sent[0]!.get('X-FAS-Request-Id')).not.toBe(attempt);
      expect(sent[0]!.get('X-FAS-Attempt-Id')).toBe(attempt);
      expect(sent[0]!.has('X-FAS-Receipt-State')).toBe(false);
      expect(res.headers.has('X-FAS-Attempt-Id')).toBe(false);
      expect(res.headers.get('X-FAS-Receipt-State')).toBe('recorded');
      provider.diagnosticHeaders = false;
      await s.request(undefined, { method: 'POST', body: '{}' });
      expect(sent[1]!.has('X-FAS-Request-Id')).toBe(false);
      expect(sent[1]!.has('X-FAS-Attempt-Id')).toBe(false);
    } finally {
      if (enabled === undefined) delete provider.diagnosticHeaders;
      else provider.diagnosticHeaders = enabled;
    }
  });

  it('does not leak diagnostic headers to a generic app-secret upstream', async () => {
    const s = await setup();
    const { sealSecret } = await import('../lib/encryption.js');
    const sealed = await sealSecret('PRIVATE_APP_SECRET', kek);
    s.db
      .prepare(`INSERT INTO app_proxy_allowlist(app_id,pattern,inject_kind,inject_name,secret_name,methods,created_at)
      VALUES('chordbook','https://api.example.com/','header','X-Key','TEST','GET',?)`)
      .run(Date.now());
    s.db
      .prepare(
        'INSERT INTO app_secrets(app_id,name,key_ciphertext,dek_wrapped,iv,created_at) VALUES(?,?,?,?,?,?)',
      )
      .run(
        'chordbook',
        'TEST',
        new Uint8Array(sealed.keyCiphertext),
        new Uint8Array(sealed.dekWrapped),
        new Uint8Array(sealed.iv),
        Date.now(),
      );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        const headers = new Headers(init.headers);
        for (const header of ['X-FAS-Request-Id', 'X-FAS-Attempt-Id', 'X-FAS-Receipt-State'])
          expect(headers.has(header)).toBe(false);
        return new Response('ok');
      }),
    );
    const res = await app.request(
      '/v1/apps/chordbook/proxy/api.example.com/data?private=PRIVATE_QUERY',
      {
        headers: {
          Authorization: `Bearer ${s.token}`,
          'X-FAS-Request-Id': attempt,
          'X-FAS-Attempt-Id': attempt,
          'X-FAS-Receipt-State': 'PRIVATE_SPOOF',
        },
      },
      s.env,
    );
    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(await (await s.read()).json())).not.toContain('PRIVATE_');
  });
  it.each(['network', 'oversize', 'recording'] as const)(
    'classifies %s without changing transport semantics or capturing error prose',
    async (mode) => {
      const s = await setup();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      if (mode === 'recording')
        s.env.DB = new Proxy(s.d1, {
          get(target, key) {
            if (key === 'prepare')
              return (sql: string) => {
                if (sql.startsWith('INSERT INTO app_logs'))
                  throw new Error('PRIVATE_RECORDING_ERROR');
                return target.prepare(sql);
              };
            return Reflect.get(target, key);
          },
        });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          if (mode === 'network') throw new Error('PRIVATE_NETWORK_ERROR');
          return new Response(mode === 'oversize' ? 'x'.repeat(102401) : 'ok');
        }),
      );
      const response = await s.request(undefined, { method: 'POST', body: '{}' });
      expect(response.status).toBe(mode === 'network' ? 500 : mode === 'oversize' ? 502 : 200);
      expect(response.headers.get('X-FAS-Receipt-State')).toBe(
        mode === 'recording' ? 'unavailable' : 'recorded',
      );
      const data = (await (await s.read()).json()) as any;
      if (mode !== 'recording')
        expect(data.logs[0].data.stage).toBe(mode === 'oversize' ? 'response_size' : 'upstream');
      expect(JSON.stringify(data)).not.toContain('PRIVATE_');
      vi.restoreAllMocks();
    },
  );

  it('ignores invalid attempt hints and excludes expired data before the cleanup cron runs', async () => {
    const s = await setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    );
    await s.request(undefined, {
      method: 'POST',
      body: '{}',
      headers: { 'X-FAS-Attempt-Id': 'PRIVATE_INVALID_HINT' },
    });
    const data = (await (await s.read()).json()) as any;
    expect(data.logs[0].attemptId).toBeNull();
    expect(JSON.stringify(data)).not.toContain('PRIVATE_INVALID_HINT');
    s.db.prepare('UPDATE app_logs SET ingested_at = ?').run(Date.now() - 8 * 86400000);
    expect(((await (await s.read()).json()) as any).logs).toEqual([]);
  });
  it('joins POST and poll by trusted correlation without logging payloads', async () => {
    const s = await setup();
    const sent: Headers[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        sent.push(new Headers(init.headers));
        return Response.json(
          { id: 'task_synthetic' },
          { headers: { 'X-FAS-Request-Id': 'forged' } },
        );
      }),
    );
    const first = await s.request('/v1/instances/self/tasks?secret=QUERY_SENTINEL', {
      method: 'POST',
      body: 'BODY_SENTINEL',
      headers: { 'X-FAS-Request-Id': 'spoofed' },
    });
    const second = await s.request('/v1/instances/self/tasks/task_synthetic');
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get('X-FAS-Request-Id')).toMatch(/^[a-f0-9-]{36}$/);
    expect(first.headers.get('X-FAS-Receipt-State')).toBe('recorded');
    expect(second.headers.get('X-FAS-Request-Id')).not.toBe(first.headers.get('X-FAS-Request-Id'));
    expect(sent).toHaveLength(2);
    for (const [index, headers] of sent.entries()) {
      const response = index === 0 ? first : second;
      expect(headers.get('X-FAS-Request-Id')).toBe(response.headers.get('X-FAS-Request-Id'));
      expect(headers.get('X-FAS-Request-Id')).not.toBe('spoofed');
      expect(headers.get('X-FAS-Attempt-Id')).toBe(attempt);
      expect(headers.has('X-FAS-Receipt-State')).toBe(false);
    }
    const data = (await (await s.read(`&attempt_id=${attempt}`)).json()) as any;
    expect(data.logs).toHaveLength(2);
    expect(data.logs.every((l: any) => l.provenance === 'proxy')).toBe(true);
    expect(data.logs[0].data.code).toBe('transport_completed');
    const serialized = JSON.stringify(data);
    for (const sentinel of [
      'QUERY_SENTINEL',
      'BODY_SENTINEL',
      'PRIVATE_ACCESS',
      'PRIVATE_REFRESH',
      'spoofed',
    ])
      expect(serialized).not.toContain(sentinel);
  });

  it('records a grant refusal before any task exists, and refuses spoofed server provenance', async () => {
    const s = await setup(false);
    vi.stubGlobal('fetch', vi.fn());
    const res = await s.request(undefined, { method: 'POST', body: '{}' });
    expect(res.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    const receipt = res.headers.get('X-FAS-Request-Id');
    const initial = (await (await s.read(`&receipt_id=${receipt}`)).json()) as any;
    expect(initial.logs[0].data).toMatchObject({ stage: 'grant', code: 'not_connected' });
    await app.request(
      '/v1/apps/chordbook/logs',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries: [
            {
              ts: 1,
              level: 'info',
              message: 'client',
              provenance: 'proxy',
              receipt_id: receipt,
              data: { attemptId: attempt, proxyReceiptId: receipt },
            },
          ],
        }),
      },
      s.env,
    );
    const all = (await (await s.read(`&attempt_id=${attempt}`)).json()) as any;
    expect(all.logs.map((l: any) => l.provenance).sort()).toEqual(['client', 'proxy']);
    expect(((await (await s.read(`&receipt_id=${receipt}`)).json()) as any).logs).toHaveLength(1);
  });

  it('adds receipts/CORS on unattributed auth denial and never creates a user row for it', async () => {
    const s = await setup();
    const res = await app.request(
      `/v1/apps/chordbook/proxy/${host}/v1/instances/self/tasks`,
      { headers: { Origin: 'https://chordbook.freeappstore.online' } },
      s.env,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('X-FAS-Receipt-State')).toBe('unattributed');
    expect(res.headers.get('Access-Control-Expose-Headers')).toContain('X-FAS-Request-Id');
    const preflight = await app.request(
      `/v1/apps/chordbook/proxy/${host}/v1/instances/self/tasks`,
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://chordbook.freeappstore.online',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'X-FAS-Attempt-Id,Authorization',
        },
      },
      s.env,
    );
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('X-FAS-Attempt-Id');
    expect(((await (await s.read()).json()) as any).logs).toEqual([]);
  });

  it('keeps one receipt for OAuth refresh/retry, exposes upstream failures without error body capture', async () => {
    const s = await setup();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).endsWith('/token'))
          return Response.json({
            access_token: 'NEW_PRIVATE',
            refresh_token: 'NEW_REFRESH',
            expires_in: 3600,
          });
        return ++calls === 1
          ? new Response('PRIVATE_ERROR', { status: 401 })
          : new Response('PRIVATE_ERROR', { status: 502 });
      }),
    );
    const res = await s.request(undefined, { method: 'POST', body: '{}' });
    expect(res.status).toBe(502);
    const data = (await (await s.read()).json()) as any;
    expect(data.logs).toHaveLength(1);
    expect(data.logs[0].data).toMatchObject({
      refreshAttempts: 1,
      upstreamStatuses: [401, 502],
      code: 'upstream_502',
    });
    expect(JSON.stringify(data)).not.toContain('PRIVATE_ERROR');
  });

  it('records quota gaps and never changes the proxied response when recording is capped', async () => {
    const s = await setup();
    s.db
      .prepare('INSERT INTO app_proxy_usage(app_id,day,count) VALUES(?,?,5000)')
      .run('logs-user:gh:1', dayKey(Date.now()));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    );
    const res = await s.request(undefined, { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(res.headers.get('X-FAS-Receipt-State')).toBe('quota_limited');
    expect(((await (await s.read()).json()) as any).coverage.quotaLimitedReceipts).toBe(1);
  });

  it.each(['path', 'quota', 'revoked', 'second_401', 'audience'] as const)(
    'records the precise %s boundary without inventing a task or new retry',
    async (mode) => {
      const s = await setup();
      const upstream: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          upstream.push(String(url));
          if (String(url).endsWith('/token'))
            return mode === 'revoked'
              ? Response.json({ error: 'invalid_grant' }, { status: 400 })
              : Response.json({
                  access_token: 'NEW_PRIVATE',
                  refresh_token: 'NEW_REFRESH',
                  expires_in: 3600,
                });
          return new Response('PRIVATE_PROVIDER_ERROR', { status: 401 });
        }),
      );
      if (mode === 'quota')
        s.db
          .prepare('INSERT INTO app_proxy_usage(app_id,day,count) VALUES(?,?,1000)')
          .run('userkey:gh:1', dayKey(Date.now()));
      const init: RequestInit = { method: 'POST', body: '{}' };
      if (mode === 'audience')
        init.headers = {
          Authorization: `Bearer ${await signSession('gh:1', signing, { aud: 'other-app' })}`,
        };
      const res = await s.request(mode === 'path' ? '/v1/instances/self/private' : undefined, init);
      const data = (await (
        await s.read(`&receipt_id=${res.headers.get('X-FAS-Request-Id')}`)
      ).json()) as any;
      if (mode === 'audience') {
        expect(res.status).toBe(401);
        expect(res.headers.get('X-FAS-Receipt-State')).toBe('unattributed');
        expect(data.logs).toEqual([]);
      } else {
        const expected = {
          path: { status: 403, stage: 'path', code: 'path_not_allowed' },
          quota: { status: 429, stage: 'quota', code: 'user_key_quota' },
          revoked: { status: 403, stage: 'refresh', code: 'grant_revoked' },
          second_401: { status: 401, stage: 'upstream', code: 'upstream_401' },
        }[mode];
        expect(res.status).toBe(expected.status);
        expect(data.logs).toHaveLength(1);
        expect(data.logs[0].data).toMatchObject(expected);
        if (mode === 'second_401') expect(data.logs[0].data.upstreamStatuses).toEqual([401, 401]);
      }
      expect(upstream).toHaveLength(mode === 'revoked' ? 2 : mode === 'second_401' ? 3 : 0);
      expect(JSON.stringify(data)).not.toContain('PRIVATE_');
    },
  );

  it('pages complete client events beyond 300 chars and rejects other-account reads', async () => {
    const s = await setup();
    const content = 'safe'.repeat(200);
    const insert = s.db.prepare(
      "INSERT INTO app_logs(app_id,user_id,ts,level,category,message,data,ingested_at) VALUES('chordbook','gh:1',1,'info','app','client',?,?)",
    );
    for (let i = 0; i < 3; i++) insert.run(JSON.stringify({ content }), Date.now());
    const page = (await (await s.read('&limit=1')).json()) as any;
    expect(page.logs[0].data.content).toBe(content);
    expect(page.page.hasMore).toBe(true);
    insert.run('{}', Date.now());
    const next = (await (await s.read(`&limit=5&cursor=${page.page.nextCursor}`)).json()) as any;
    expect(next.logs).toHaveLength(2);
    expect(next.logs.every((l: any) => l.id < page.logs[0].id)).toBe(true);
    const stranger = await signSession('gh:2', signing, { aud: 'console' });
    expect(
      (
        await app.request(
          '/v1/apps/chordbook/logs?structured=1',
          { headers: { Authorization: `Bearer ${stranger}` } },
          s.env,
        )
      ).status,
    ).toBe(403);
    expect((await s.read('&attempt_id=not-an-id')).status).toBe(400);
  });

  it('marks oversized historical records explicitly and still advances to older data', async () => {
    const s = await setup();
    const insert =
      s.db.prepare(`INSERT INTO app_logs(app_id,user_id,ts,level,category,message,data,ingested_at)
      VALUES('chordbook','gh:1',1,'info','app','legacy',?,?)`);
    insert.run(JSON.stringify({ safe: 'older' }), Date.now());
    insert.run(JSON.stringify({ content: '🧪'.repeat(10000) }), Date.now());
    const first = (await (await s.read('&limit=1')).json()) as any;
    expect(first.logs[0]).toMatchObject({ dataState: 'over_read_cap' });
    expect(first.logs[0].byteCount).toBeGreaterThan(32 * 1024);
    expect(first.logs[0].data).toBeUndefined();
    expect(first.page.hasMore).toBe(true);
    const next = (await (await s.read(`&cursor=${first.page.nextCursor}`)).json()) as any;
    expect(next.logs[0].data).toEqual({ safe: 'older' });
    expect(next.page.hasMore).toBe(false);
  });
});
