import { describe, expect, it } from 'vitest';
import { app } from '../index.js';
import { LIVE_LIMITS, type LiveTicket } from '../lib/live.js';
import { signPayload, signSession, verifyPayload } from '../lib/session.js';

const KEY = 'live-test-key'.repeat(6);
function setup() {
  const names: string[] = [],
    requests: Request[] = [],
    queries: string[] = [];
  const DB = {
    prepare(sql: string) {
      queries.push(sql);
      let bound: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) {
          bound = args;
          return statement;
        },
        async first() {
          if (sql.includes('FROM users'))
            return { id: bound[0], github_login: bound[0], avatar_url: null };
          if (sql.includes('FROM apps'))
            return bound[0] === 'missing' ? null : { ok: 1, owner_id: 'owner' };
          return null;
        },
      };
      return statement;
    },
  };
  const env = {
    DB,
    SESSION_SIGNING_KEY: KEY,
    ACCOUNT_LIVE: {
      idFromName(name: string) {
        names.push(name);
        return name;
      },
      get() {
        return {
          fetch(request: Request) {
            requests.push(request);
            return new Response('joined');
          },
        };
      },
    },
  };
  return { env, names, requests, queries };
}
const bearer = async (uid = 'u1', aud = 'app') => `Bearer ${await signSession(uid, KEY, { aud })}`;
async function issue(
  s: ReturnType<typeof setup>,
  uid = 'u1',
  body?: string,
  aud = 'app',
  appId = 'app',
  topic = 'library',
) {
  return app.request(
    `/v1/apps/${appId}/live/${topic}/ticket`,
    {
      method: 'POST',
      headers: { Authorization: await bearer(uid, aud) },
      ...(body === undefined ? {} : { body }),
    },
    s.env as never,
  );
}
async function join(
  s: ReturnType<typeof setup>,
  ticket: string,
  topic = 'library',
  appId = 'app',
  extra = '',
) {
  return app.request(
    `/v1/apps/${appId}/live/${topic}?ticket=${encodeURIComponent(ticket)}${extra}`,
    {
      headers: {
        Upgrade: 'websocket',
        Authorization: 'Bearer must-not-forward',
        Cookie: 'must-not-forward=1',
      },
    },
    s.env as never,
  );
}
const ticketOf = async (response: Response) =>
  ((await response.json()) as { ticket: string }).ticket;

describe('account live routes', () => {
  it('requires app-bound sign-in and an existing app', async () => {
    const s = setup();
    expect(
      (await app.request('/v1/apps/app/live/library/ticket', { method: 'POST' }, s.env as never))
        .status,
    ).toBe(401);
    for (const audience of ['other-app', 'console'])
      expect((await issue(s, 'u1', undefined, audience)).status).toBe(403);
    expect((await issue(s, 'u1', undefined, 'missing', 'missing')).status).toBe(404);
  });

  it('issues a short-lived no-store ticket with only server-chosen account/app claims', async () => {
    const s = setup(),
      response = await issue(s, 'u1', '{"label":"My phone"}');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const ticket = await ticketOf(response);
    const claims = await verifyPayload<LiveTicket>(ticket, KEY);
    expect(claims).toMatchObject({
      typ: 'live',
      uid: 'u1',
      appId: 'app',
      topic: 'library',
      label: 'My phone',
    });
    expect(claims!.exp * 1000 - Date.now()).toBeLessThanOrEqual(LIVE_LIMITS.ticketSeconds * 1000);
    expect(claims!.leaseUntil - Date.now()).toBeLessThanOrEqual(LIVE_LIMITS.leaseMs);
    expect(s.queries.some((query) => /app_rooms|INSERT|UPDATE/.test(query))).toBe(false);
  });

  it('isolates normal users, app owners, apps, and binds the full identity tuple', async () => {
    const s = setup();
    for (const [uid, appId] of [
      ['u1', 'app'],
      ['u2', 'app'],
      ['owner', 'app'],
      ['u1', 'other'],
      ['a:b', 'cc'],
      ['b', 'c-a'],
    ]) {
      const issued = await issue(s, uid, undefined, appId, appId);
      expect(issued.status, `${uid}/${appId} ticket`).toBe(200);
      const ticket = await ticketOf(issued);
      const response = await join(s, ticket, 'library', appId);
      expect(response.status, `${uid}/${appId}: ${await response.text()}`).toBe(200);
    }
    expect(new Set(s.names).size).toBe(6);
    expect(s.names.slice(0, 3)).toEqual(['["app","u1"]', '["app","u2"]', '["app","owner"]']);
  });

  it('does not let client-selected identity, credentials, or headers reach the relay', async () => {
    const s = setup(),
      ticket = await ticketOf(await issue(s));
    expect(
      (await join(s, ticket, 'library', 'app', '&uid=victim&label=forged&expiresAt=9999999999999'))
        .status,
    ).toBe(200);
    const request = s.requests[0]!;
    expect([...new URL(request.url).searchParams.keys()].sort()).toEqual([
      'expiresAt',
      'label',
      'topic',
    ]);
    expect(request.url).not.toMatch(/ticket|token|victim|forged/);
    expect(request.headers.has('Authorization')).toBe(false);
    expect(request.headers.has('Cookie')).toBe(false);
    expect((await issue(s, 'owner', '{"uid":"victim"}')).status).toBe(400);
  });

  it('rejects altered, expired, wrong-topic/app tickets and session tokens', async () => {
    const s = setup(),
      ticket = await ticketOf(await issue(s));
    expect((await join(s, ticket, 'other')).status).toBe(401);
    expect((await join(s, ticket, 'library', 'other-app')).status).toBe(401);
    expect((await join(s, `${ticket}x`)).status).toBe(401);
    expect((await join(s, (await bearer()).slice(7))).status).toBe(401);
    const claims = (await verifyPayload<LiveTicket>(ticket, KEY))!;
    for (const changed of [
      { exp: 1 },
      { leaseUntil: 1 },
      { leaseUntil: Date.now() + LIVE_LIMITS.leaseMs * 2 },
      { typ: 'room' },
      { uid: null },
    ])
      expect((await join(s, await signPayload({ ...claims, ...changed }, KEY))).status).toBe(401);
    expect(s.requests).toHaveLength(0);
  });

  it('validates topic/options and requires a websocket upgrade', async () => {
    const s = setup();
    for (const topic of ['has%20space', 'x'.repeat(65), '..%2Fother'])
      expect((await issue(s, 'u1', undefined, 'app', 'app', topic)).status).toBe(400);
    for (const options of [
      'null',
      '[]',
      '{broken',
      '{"label":2}',
      JSON.stringify({ label: 'x'.repeat(65) }),
    ])
      expect((await issue(s, 'u1', options)).status).toBe(400);
    expect((await issue(s, 'u1', 'x'.repeat(1025))).status).toBe(413);
    expect(
      (await app.request('/v1/apps/app/live/library?ticket=x', {}, s.env as never)).status,
    ).toBe(400);
  });
});
