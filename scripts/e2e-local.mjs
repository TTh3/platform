#!/usr/bin/env node
// End-to-end smoke test against `wrangler dev`.
//
// Mints a session token with a known signing key (matches .dev.vars) and
// exercises every authenticated route. Run with:
//   pnpm dev:backend       # in one shell
//   node scripts/e2e-local.mjs
//
// Catches bugs that unit tests can't: real D1 type round-tripping,
// WebSocket upgrade flow through the Worker → Durable Object boundary,
// and quota math against actual stored bytes.

import { waitForSmoke } from './wait-for-smoke.mjs';

const API = process.env.API ?? 'http://localhost:8787';
const KEY =
  process.env.SESSION_SIGNING_KEY ??
  'local_test_key_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const APP_ID = 'e2e';

let passed = 0;
let failed = 0;

function pass(label) {
  passed++;
  console.log(`  ✅ ${label}`);
}
function fail(label, detail) {
  failed++;
  console.log(`  ❌ ${label}\n     ${detail}`);
}
function assert(cond, label, detail = '') {
  cond ? pass(label) : fail(label, detail);
}

function b64url(s) {
  return Buffer.from(s).toString('base64url');
}

async function hmac(data, key) {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data));
  return Buffer.from(sig).toString('base64url');
}

async function mintSession(uid, aud = APP_ID) {
  // An app session, as the auth flow delivers one to APP_ID; app routes refuse a token without aud.
  const payload = {
    uid,
    aud,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const body = b64url(JSON.stringify(payload));
  const sig = await hmac(body, KEY);
  return `${body}.${sig}`;
}

async function req(path, init = {}, token) {
  const headers = { ...(init.headers ?? {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${API}${path}`, { ...init, headers });
}

async function main() {
  console.log(`\n=== e2e against ${API} ===\n`);

  // health
  let res = await fetch(`${API}/health`);
  assert(res.status === 200, '/health returns 200');

  // unauthenticated probes
  res = await fetch(`${API}/v1/auth/me`);
  assert(res.status === 401, '/v1/auth/me without token returns 401');

  res = await fetch(`${API}/v1/apps/${APP_ID}/kv/x`);
  assert(res.status === 401, 'KV read without token returns 401');

  // mint a valid session (the test user gh:1 was inserted into local D1)
  const token = await mintSession('gh:1');

  res = await req('/v1/auth/me', {}, token);
  assert(res.status === 200, '/v1/auth/me with valid token returns 200');
  const me = res.status === 200 ? await res.json() : null;
  assert(me?.login === 'testuser', '/v1/auth/me returns the right user', JSON.stringify(me));

  // KV happy path
  res = await req(
    `/v1/apps/${APP_ID}/kv/foo`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    },
    token,
  );
  assert(res.status === 204, 'KV PUT returns 204');

  res = await req(`/v1/apps/${APP_ID}/kv/foo`, {}, token);
  const got = res.status === 200 ? await res.json() : null;
  assert(
    res.status === 200 && got?.hello === 'world',
    'KV GET returns the value we set',
    JSON.stringify(got),
  );

  // KV overwrite
  res = await req(
    `/v1/apps/${APP_ID}/kv/foo`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hello: 'mars' }),
    },
    token,
  );
  assert(res.status === 204, 'KV overwrite returns 204');
  res = await req(`/v1/apps/${APP_ID}/kv/foo`, {}, token);
  const got2 = res.status === 200 ? await res.json() : null;
  assert(got2?.hello === 'mars', 'KV GET returns overwritten value');

  // KV empty body 400
  res = await req(`/v1/apps/${APP_ID}/kv/empty`, { method: 'PUT', body: '' }, token);
  assert(res.status === 400, 'KV PUT with empty body returns 400');

  // KV oversize 413
  const big = JSON.stringify({ x: 'a'.repeat(70 * 1024) });
  res = await req(
    `/v1/apps/${APP_ID}/kv/big`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: big },
    token,
  );
  assert(res.status === 413, 'KV PUT oversize returns 413');

  // KV missing key
  res = await req(`/v1/apps/${APP_ID}/kv/nonexistent`, {}, token);
  assert(res.status === 404, 'KV GET missing key returns 404');

  // KV delete + verify
  res = await req(`/v1/apps/${APP_ID}/kv/foo`, { method: 'DELETE' }, token);
  assert(res.status === 204, 'KV DELETE returns 204');
  res = await req(`/v1/apps/${APP_ID}/kv/foo`, {}, token);
  assert(res.status === 404, 'KV GET after DELETE returns 404');

  // WebSocket — connect, send, receive
  console.log('\n--- WebSocket room round-trip ---');
  await testWebSocket(token);

  console.log('\n--- Private live device relay ---');
  await testLiveDevices(token);

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
}

async function testWebSocket(token) {
  // Each socket needs its own short-lived room ticket (#435).
  const wsUrl = async () => {
    const res = await fetch(`${API}/v1/apps/${APP_ID}/rooms/lobby/ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const { ticket } = await res.json();
    return `${API.replace(/^http/, 'ws')}/v1/apps/${APP_ID}/rooms/lobby?ticket=${encodeURIComponent(ticket)}`;
  };

  const a = new WebSocket(await wsUrl());
  const b = new WebSocket(await wsUrl());

  const aMsgs = [];
  const bMsgs = [];
  a.addEventListener('message', (ev) => aMsgs.push(JSON.parse(ev.data)));
  b.addEventListener('message', (ev) => bMsgs.push(JSON.parse(ev.data)));

  try {
    await waitForSmoke(
      () => [a, b].every((socket) => socket.readyState === WebSocket.OPEN),
      'both WebSocket upgrades',
    );
    pass('two WebSocket clients connected');

    // After both connect, both should have received a peers broadcast.
    await waitForSmoke(
      () => aMsgs.some((m) => m.kind === 'peers') && bMsgs.some((m) => m.kind === 'peers'),
      'peer broadcasts',
    );
    const aSawPeers = aMsgs.some((m) => m.kind === 'peers');
    const bSawPeers = bMsgs.some((m) => m.kind === 'peers');
    assert(aSawPeers && bSawPeers, 'both clients received a peers message');

    // a sends — b should receive (a should NOT, since broadcast skips sender)
    a.send(JSON.stringify({ kind: 'msg', data: { tag: 'from-a' } }));
    await waitForSmoke(
      () => bMsgs.some((m) => m.kind === 'msg' && m.data?.tag === 'from-a'),
      'room broadcast',
    );

    const bGotMsg = bMsgs.find((m) => m.kind === 'msg' && m.data?.tag === 'from-a');
    assert(!!bGotMsg, "client b received a's message", `bMsgs=${JSON.stringify(bMsgs)}`);
    if (bGotMsg) {
      assert(
        typeof bGotMsg.from === 'object' &&
          typeof bGotMsg.from.uid === 'string' &&
          typeof bGotMsg.from.login === 'string',
        'msg.from is { uid, login }',
        `from=${JSON.stringify(bGotMsg.from)}`,
      );
    }

    // Oversize message — should be dropped + warned (not crash the connection).
    const huge = 'x'.repeat(5000);
    a.send(JSON.stringify({ kind: 'msg', data: { huge } }));
    await waitForSmoke(
      () => aMsgs.some((m) => m.kind === 'error' && m.error === 'message_too_large'),
      'oversize error response',
    );
    const aGotError = aMsgs.find((m) => m.kind === 'error' && m.error === 'message_too_large');
    assert(!!aGotError, 'oversize message → "message_too_large" error to sender');

    // The later error frame acknowledges processing on a's ordered socket stream.
    // Any incorrectly echoed earlier broadcast would now have arrived before it.
    assert(
      !aMsgs.some((m) => m.kind === 'msg'),
      'sender does not receive their own broadcast',
      `aMsgs=${JSON.stringify(aMsgs)}`,
    );
  } finally {
    a.close();
    b.close();
  }
}

// Real Worker -> Durable Object two-client test. No browser is involved.
async function testLiveDevices(token) {
  const sockets = [];
  const open = async (auth, topic = 'handoff', label = 'Test device') => {
    const response = await req(
      `/v1/apps/${APP_ID}/live/${topic}/ticket`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label }),
      },
      auth,
    );
    if (!response.ok) throw new Error(`live ticket failed: ${response.status}`);
    const { ticket } = await response.json();
    const socket = new WebSocket(
      `${API.replace(/^http/, 'ws')}/v1/apps/${APP_ID}/live/${topic}?ticket=${encodeURIComponent(ticket)}`,
    );
    const messages = [];
    socket.addEventListener('message', (event) => messages.push(JSON.parse(event.data)));
    sockets.push(socket);
    await waitForSmoke(() => messages.some((m) => m.kind === 'welcome'), 'live welcome');
    return { socket, messages, peerId: messages.find((m) => m.kind === 'welcome').peerId };
  };
  const send = (peer, id, data, to) =>
    peer.socket.send(JSON.stringify({ kind: 'msg', id, data, ...(to ? { to } : {}) }));
  try {
    const a = await open(token, 'handoff', 'Desktop');
    const b = await open(token, 'handoff', 'Phone');
    const otherTopic = await open(token, 'other-topic');
    // Cross-store-style signed test identity needs no extra local fixture row.
    // This is a different account in the same app, not an app role.
    const outsider = await open(await mintSession('e2e-other-account'));
    await waitForSmoke(
      () => a.messages.some((m) => m.kind === 'peers' && m.peers.length === 2),
      'distinct live devices',
    );
    assert(a.peerId !== b.peerId, 'same-account devices have distinct peer ids');
    assert(
      otherTopic.messages[0].peers.length === 1 && outsider.messages[0].peers.length === 1,
      'other topics/accounts cannot discover private devices',
    );
    send(a, 'handoff-1', { content: 'synthetic local data' }, b.peerId);
    await waitForSmoke(
      () => b.messages.some((m) => m.id === 'handoff-1'),
      'targeted live delivery',
    );
    const received = b.messages.find((m) => m.id === 'handoff-1');
    assert(
      received.from === a.peerId && received.data.content === 'synthetic local data',
      'targeted data reaches exact device',
    );
    // Receiver acknowledgement proves a complete bidirectional handoff path.
    send(b, 'applied-1', { applied: 'handoff-1' }, a.peerId);
    await waitForSmoke(() => a.messages.some((m) => m.id === 'applied-1'), 'live acknowledgement');
    send(a, 'cross-topic', 'must not leak', otherTopic.peerId);
    await waitForSmoke(
      () => a.messages.some((m) => m.id === 'cross-topic' && m.error === 'recipient_unavailable'),
      'cross-topic refusal',
    );
    send(outsider, 'cross-account', 'must not leak', b.peerId);
    await waitForSmoke(
      () =>
        outsider.messages.some(
          (m) => m.id === 'cross-account' && m.error === 'recipient_unavailable',
        ),
      'cross-account refusal',
    );
    assert(
      !b.messages.some((m) => m.id === 'cross-account') &&
        !otherTopic.messages.some((m) => m.id === 'cross-topic'),
      'private relay refuses cross-account/topic targets',
    );
    // Ordered round-trip barriers replace arbitrary sleeps in negative checks.
    send(otherTopic, 'topic-barrier', 'barrier', 'missing');
    await waitForSmoke(
      () => otherTopic.messages.some((m) => m.id === 'topic-barrier' && m.kind === 'error'),
      'topic barrier',
    );
    assert(
      !otherTopic.messages.some((m) => m.kind === 'msg') &&
        !outsider.messages.some((m) => m.kind === 'msg'),
      'private payload is absent from unrelated connections',
    );
    const wrongAudience = await req(
      `/v1/apps/${APP_ID}/live/handoff/ticket`,
      { method: 'POST' },
      await mintSession('gh:1', 'wrong-app'),
    );
    assert(wrongAudience.status === 403, 'live relay refuses sessions delivered to another app');
    a.socket.send(JSON.stringify({ kind: 'msg', id: 'oversized-live', data: 'x'.repeat(17000) }));
    await waitForSmoke(
      () => a.messages.some((m) => m.error === 'message_too_large'),
      'live byte limit',
    );
    pass('live relay enforces frame budget in real workerd');
  } finally {
    for (const socket of sockets) socket.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
