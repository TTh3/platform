// Run only on a GitHub Actions runner: wrangler bundles the fixture there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const probe = createServer();
await new Promise((yes, no) => { probe.once('error', no); probe.listen(0, '127.0.0.1', yes); });
const port = probe.address().port;
await new Promise((yes) => probe.close(yes));
const origin = `http://127.0.0.1:${port}`;
const state = await mkdtemp(join(tmpdir(), 'fas-token-scopes-'));
const worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--config', 'test/token-scopes/wrangler.toml', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
for (const pipe of [worker.stdout, worker.stderr]) pipe.on('data', (chunk) => { log = (log + chunk).slice(-12000); });
let exited = false;
worker.once('exit', () => { exited = true; });
const broad = 'read write runtime app_read app_write app_destructive';

async function exchange(body, previous = false) {
  return fetch(`${origin}/${previous ? 'previous-token' : 'token'}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
}
async function authorize(codeScope, legacy = false, previous = false, requested = broad, existingClient) {
  const redirect = `${origin}/client-callback`;
  const registered = existingClient ? undefined : await fetch(`${origin}/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Scope regression fixture', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  });
  if (registered) assert(registered.ok, `registration HTTP ${registered.status}`);
  const client = existingClient ? { client_id: existingClient } : await registered.json();
  const verifier = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: requested, code_challenge: challenge, code_challenge_method: 'S256', ...(legacy ? { legacy: '1' } : {}) });
  const authorized = await fetch(`${origin}/authorize?${query}`, { redirect: 'manual' });
  assert.equal(authorized.status, 302);
  const code = new URL(authorized.headers.get('location')).searchParams.get('code');
  const result = await exchange({ grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: redirect, code_verifier: verifier, code, ...(codeScope === undefined ? {} : { scope: codeScope }) }, previous);
  assert(result.ok, `authorization code exchange HTTP ${result.status}`);
  return { client: client.client_id, ...(await result.json()) };
}
async function props(token) {
  const response = await fetch(`${origin}/api/props`, { headers: { Authorization: `Bearer ${token}` } });
  assert(response.ok, `resource HTTP ${response.status}`);
  return response.json();
}
async function denied(token) {
  for (const path of ['write', 'app-write']) {
    const response = await fetch(`${origin}/api/${path}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 403, `${path}: restricted token must not inherit broad grant props`);
    await response.body?.cancel();
  }
}
try {
  const deadline = Date.now() + 60000;
  while (true) {
    if (exited) throw new Error(`Scope Worker exited before ready: ${log}`);
    try {
      const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1000) });
      await response.body?.cancel();
      if (response.ok) break;
    } catch { /* Wait for the local-only Worker. */ }
    if (Date.now() >= deadline) throw new Error(`Scope Worker startup timed out: ${log}`);
    await new Promise((yes) => setTimeout(yes, 100));
  }
  const initial = await authorize();
  const full = await props(initial.access_token);
  assert.equal(full.canWrite, true);
  assert.equal(full.tokenScopeVersion, 1);
  assert(full.appPermissions.includes('app_write'));
  // Reproduce ChatGPT's original read-only link. Follow the tool challenge into
  // fresh explicit consent using the same registered client, never a token edit.
  const readLink = await authorize(undefined, false, false, 'read');
  async function challenge(token, path, expected) {
    const denied = await fetch(`${origin}/api/${path}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(denied.status, 403);
    const error = await denied.json();
    assert.equal(error.isError, true);
    const value = error._meta['mcp/www_authenticate'][0];
    assert.match(value, /error="insufficient_scope"/);
    const scope = value.match(/(?:^|, )scope="([^"]+)"/)[1];
    assert.equal(scope, expected);
    return scope;
  }
  const readStepScope = await challenge(readLink.access_token, 'app-read', 'read app_read');
  const readStep = await authorize(undefined, false, false, readStepScope, readLink.client);
  assert.deepEqual((await props(readStep.access_token)).appPermissions, ['app_read']);
  const writeStepScope = await challenge(readStep.access_token, 'app-write', 'read app_read app_write');
  const writeStep = await authorize(undefined, false, false, writeStepScope, readLink.client);
  assert.deepEqual((await props(writeStep.access_token)).appPermissions, ['app_read', 'app_write']);
  assert.deepEqual((await props(readLink.access_token)).scopes, ['read'], 'step-up must not broaden or revoke the original read token');
  assert.deepEqual((await props(readStep.access_token)).scopes, ['read', 'app_read']);
  const stepRefresh = await exchange({ grant_type: 'refresh_token', client_id: writeStep.client, refresh_token: writeStep.refresh_token, scope: 'read app_read' });
  assert(stepRefresh.ok);
  const narrowedStepToken = (await stepRefresh.json()).access_token;
  assert.deepEqual((await props(narrowedStepToken)).appPermissions, ['app_read']);
  await challenge(narrowedStepToken, 'app-write', 'read app_read app_write');
  const narrowedCode = await authorize('read app_read');
  const codeProps = await props(narrowedCode.access_token);
  assert.deepEqual(codeProps.scopes, ['read', 'app_read']);
  await denied(narrowedCode.access_token);

  const refresh = await exchange({ grant_type: 'refresh_token', client_id: initial.client, refresh_token: initial.refresh_token, scope: 'read app_read' });
  assert(refresh.ok, `refresh HTTP ${refresh.status}`);
  const refreshed = await refresh.json();
  const refreshedProps = await props(refreshed.access_token);
  assert.deepEqual(refreshedProps.scopes, ['read', 'app_read']);
  assert.equal(refreshedProps.authorizationId, full.authorizationId);
  assert.equal(refreshedProps.clientId, full.clientId);
  await denied(refreshed.access_token);

  // An old downscoped token still carries its original broad consent props.
  // It must be refused before any resource handler, then recover through the
  // fixed refresh callback rather than initializing a new broad actor session.
  const previous = await authorize('read app_read', false, true);
  for (const path of ['props', 'write', 'app-write']) {
    const refused = await fetch(`${origin}/api/${path}`, { headers: { Authorization: `Bearer ${previous.access_token}` } });
    assert.equal(refused.status, 401, 'pre-patch unmarked tokens must refresh before any protected handler');
    await refused.body?.cancel();
  }
  const repaired = await exchange({ grant_type: 'refresh_token', client_id: previous.client, refresh_token: previous.refresh_token, scope: 'read app_read' });
  assert(repaired.ok);
  const repairedToken = (await repaired.json()).access_token;
  const repairedProps = await props(repairedToken);
  assert.equal(repairedProps.tokenScopeVersion, 1);
  assert.deepEqual(repairedProps.scopes, ['read', 'app_read']);
  await denied(repairedToken);

  const noScopes = await exchange({ grant_type: 'refresh_token', client_id: initial.client, refresh_token: refreshed.refresh_token, scope: 'not-granted' });
  assert(noScopes.ok);
  const empty = await noScopes.json();
  assert.deepEqual((await props(empty.access_token)).scopes, []);
  await denied(empty.access_token);
  // Empty scope syntax must be rejected before the provider treats it as omitted.
  const invalid = await exchange({ grant_type: 'refresh_token', client_id: initial.client, refresh_token: empty.refresh_token, scope: '' });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'invalid_scope');
  const duplicate = await fetch(`${origin}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'scope=read&scope=' });
  assert.equal(duplicate.status, 400);
  assert.equal((await duplicate.json()).error, 'invalid_request');
  // Omission legitimately requests the original grant, not a permanent downscope.
  const restored = await exchange({ grant_type: 'refresh_token', client_id: initial.client, refresh_token: empty.refresh_token });
  assert(restored.ok);
  assert.deepEqual((await props((await restored.json()).access_token)).scopes, broad.split(' '));

  const legacy = await authorize(undefined, true);
  const legacyProps = await props(legacy.access_token);
  assert.deepEqual(legacyProps.scopes, ['read', 'write', 'runtime']);
  assert.deepEqual(legacyProps.appPermissions, []);
  const legacyRefreshed = await exchange({ grant_type: 'refresh_token', client_id: legacy.client, refresh_token: legacy.refresh_token, scope: 'read app_read' });
  assert(legacyRefreshed.ok);
  const legacyNext = await props((await legacyRefreshed.json()).access_token);
  assert.deepEqual(legacyNext.scopes, ['read']);
  assert.equal(legacyNext.authorizationId, legacyProps.authorizationId);
  await denied((await authorize('not-granted')).access_token);
  console.log('Real OAuth provider code/refresh downscopes, empty grants, stable identities, legacy migration and token syntax checks passed.');
} finally {
  worker.kill('SIGTERM');
  await new Promise((yes) => { if (exited) yes(); else worker.once('exit', yes); });
  await rm(state, { recursive: true, force: true });
}
