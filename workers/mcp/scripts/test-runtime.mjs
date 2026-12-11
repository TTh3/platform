import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const portProbe = createServer();
await new Promise((resolve, reject) => { portProbe.once('error', reject); portProbe.listen(0, '127.0.0.1', resolve); });
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
const state = await mkdtemp(join(tmpdir(), 'fas-mcp-runtime-'));
let worker;
let log = '';
let exited = false;
function launch() {
  exited = false;
  worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--config', 'test/runtime/wrangler.toml', '--port', `${port}`, '--persist-to', state], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  worker.on('exit', () => { exited = true; });
  for (const output of [worker.stdout, worker.stderr]) output.on('data', (chunk) => { log = (log + chunk).slice(-8000); });
}
async function stop() {
  if (!worker || exited) return;
  const ending = new Promise((resolve) => worker.once('exit', resolve));
  try { if (process.platform !== 'win32') process.kill(-worker.pid, 'SIGTERM'); else worker.kill('SIGTERM'); }
  catch { worker.kill('SIGTERM'); }
  await ending;
}
const url = new URL(`http://127.0.0.1:${port}/mcp`);
const client = new Client({ name: 'fas-runtime-test', version: '1.0.0' });
const secondClient = new Client({ name: 'fas-runtime-other-context-test', version: '1.0.0' });
async function ready() {
  const deadline = Date.now() + 60_000;
  while (true) {
    if (exited) throw new Error(`Worker exited before ready:\n${log}`);
    try { const response = await fetch(url, { signal: AbortSignal.timeout(1000) }); await response.body?.cancel(); break; }
    catch { if (Date.now() >= deadline) throw new Error(`Worker startup timed out:\n${log}`); await new Promise((r) => setTimeout(r, 100)); }
  }
}
let rpcId = 500;
async function direct(session, context = '', method = 'POST', address = url, body) {
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', 'mcp-protocol-version': '2025-03-26' };
  if (session !== undefined) headers['mcp-session-id'] = session;
  if (context) headers['X-Test-Context'] = context;
  return fetch(address, {
    method, headers, signal: AbortSignal.timeout(10000),
    ...(method === 'POST' ? { body: JSON.stringify(body ?? { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'runtime_test_context', arguments: {} } }) } : {}),
  });
}
async function inspected(response) {
  assert.equal(response.status, 200);
  const raw = await response.text();
  const message = response.headers.get('content-type')?.includes('text/event-stream')
    ? raw.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6))).find((value) => value.result?.content)
    : JSON.parse(raw);
  assert(message?.result?.content && !message.result.isError, 'test metadata tool returned a result');
  return JSON.parse(message.result.content[0].text);
}
async function rejectedContexts(session) {
  for (const context of ['other-account', 'other-grant', 'scope-down', 'empty-scope', 'read-only'])
    for (const method of ['POST', 'GET', 'DELETE']) {
      const response = await direct(session, context, method);
      assert.equal(response.status, 403, `${method} rejects mismatched authorization context`);
      await response.body?.cancel();
    }
  for (const context of ['legacy-token', 'invalid-version'])
    for (const method of ['POST', 'GET', 'DELETE'])
      for (const candidate of [undefined, session]) {
        const response = await direct(candidate, context, method);
        assert.equal(response.status, 401, `${method} requires renewed effective-scope authorization`);
        await response.body?.cancel();
      }
}
try {
  launch();
  await ready();
  const transport = new StreamableHTTPClientTransport(url);
  await client.connect(transport);
  const session = transport.sessionId;
  assert.match(session, /^fas1\.[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/);
  const otherTransport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'X-Test-Context': 'other-account' } } });
  await secondClient.connect(otherTransport);
  const tools = await client.listTools();
  assert(tools.tools.some((tool) => tool.name === 'sdk_reference'));
  for (const name of ['list_open_apps', 'app_tools', 'app_call'])
    assert.deepEqual(tools.tools.find((tool) => tool.name === name)?._meta?.securitySchemes,
      [{ type: 'oauth2', scopes: ['app_read'] }], `${name}: tool discovery must advertise live OAuth scopes`);
  assert.deepEqual(tools.tools.find((tool) => tool.name === 'request_live_app_changes')?._meta?.securitySchemes,
    [{ type: 'oauth2', scopes: ['app_read', 'app_write'] }], 'explicit change-consent tool must statically advertise app_write');
  // FAS stores no app data on the server (ADR-004): the #734 app-data tools stay removed.
  assert(!tools.tools.some((tool) => tool.name === 'app_guide' || tool.name.startsWith('app_data_')), 'app data tools must not be registered');
  // AI directories (Claude Connectors, ChatGPT Apps) reject tools without a title
  // and explicit read-only / destructive / open-world hints (#539).
  for (const tool of tools.tools) {
    assert(tool.name.length <= 64, `${tool.name}: name over 64 chars`);
    assert(tool.title || tool.annotations?.title, `${tool.name}: missing title`);
    for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
      assert.equal(typeof tool.annotations?.[hint], 'boolean', `${tool.name}: ${hint} must be an explicit boolean`);
    }
    assert(!(tool.annotations.readOnlyHint && tool.annotations.destructiveHint), `${tool.name}: read-only tool marked destructive`);
  }
  assert(tools.tools.some((tool) => tool.name === 'agent_diagnostics'), 'diagnostics must be registered by production init');
  const diagnosticSession = '12345678-1234-4123-8123-123456789abc';
  const diagnostics = await client.callTool({ name: 'agent_diagnostics', arguments: { session_id: diagnosticSession } });
  assert(!diagnostics.isError && diagnostics.structuredContent?.diagnostics?.version === 1, 'owned diagnostics cross the actual MCP transport');
  assert(JSON.stringify(diagnostics).includes('Brand fonts'), 'diagnostics retain actionable safe check outcomes');
  const existingStatus = await client.callTool({ name: 'agent_status', arguments: { session_id: diagnosticSession } });
  assert(!existingStatus.isError && JSON.stringify(existingStatus).includes('Check failed: Brand fonts'), 'existing status clients receive actionable diagnostics');
  const otherDiagnostics = await secondClient.callTool({ name: 'agent_diagnostics', arguments: { session_id: diagnosticSession } });
  assert(otherDiagnostics.isError === true && !JSON.stringify(otherDiagnostics).includes('Brand fonts'), 'another account is refused before receiving session diagnostics');
  const malformedDiagnostics = await client.callTool({ name: 'agent_diagnostics', arguments: { session_id: '../escape' } });
  assert(malformedDiagnostics.isError === true, 'malformed diagnostic targets are refused');
  const guide = await client.callTool({ name: 'sdk_reference', arguments: { feature: 'forms' } });
  assert(!guide.isError && JSON.stringify(guide).includes('EditItemButton'));
  const refused = await client.callTool({ name: 'sdk_reference', arguments: { feature: 'forms', excessive: Array(10_001).fill(0) } });
  assert.equal(refused.isError, true, 'SDK must reject excess input elements');
  const oversized = await fetch(url, { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1) });
  assert.equal(oversized.status, 413);
  const beforeCold = await inspected(await direct(session));
  assert.equal(beforeCold.userId, 'runtime-test');
  const buffered = await direct(session, '', 'POST', url, { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'list_open_apps', arguments: {} } });
  assert.equal(buffered.status, 200);
  assert.equal(buffered.headers.get('cache-control'), 'no-store', 'runtime responses use the bounded edge buffer');
  assert.equal(buffered.headers.get('mcp-session-id'), session, 'runtime buffering preserves the authorization-bound session');
  assert(buffered.headers.get('content-type')?.includes('text/event-stream'), 'buffering preserves SSE protocol content type');
  assert((await buffered.text()).includes('temporarily disabled'), 'the runtime feature remains disabled in this harness');
  const batch = await direct(session, '', 'POST', url, [{ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'list_open_apps', arguments: {} } }]);
  assert.equal(batch.status, 400, 'runtime batches are refused before actor dispatch');
  await batch.body?.cancel();
  await rejectedContexts(session);
  assert.equal((await inspected(await direct(otherTransport.sessionId, 'other-account'))).userId, 'other-test-account');
  assert.equal((await inspected(await direct(session, 'refreshed'))).authorizationId, 'fixed-test-authorization');
  for (const candidate of [session.split('.')[1], `${session.slice(0, -10)}0000000000`]) {
    const response = await direct(candidate);
    assert.equal(response.status, 403, 'raw or altered transport session is refused');
    await response.body?.cancel();
  }
  for (const path of [`/mcp?sessionId=${session}`, '/mcp/sse', '/mcp/message']) {
    const response = await direct(undefined, '', 'POST', new URL(path, url));
    assert.equal(response.status, 403, 'legacy/query transport address is refused');
    await response.body?.cancel();
  }
  const bodySession = await direct(undefined, '', 'POST', url, { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name: 'runtime_test_context', arguments: {}, sessionId: session } });
  assert.equal(bodySession.status, 400, 'body fields cannot address an existing transport session');
  await bodySession.body?.cancel();
  await Promise.all([client.close(), secondClient.close()]);
  await stop();
  launch();
  await ready();
  await rejectedContexts(session);
  const afterCold = await inspected(await direct(session));
  assert.equal(afterCold.userId, 'runtime-test');
  assert.notEqual(afterCold.coldStartId, beforeCold.coldStartId, 'worker restart verifies a cold Durable Object activation');
  const ended = await direct(session, '', 'DELETE');
  assert(ended.ok, 'matching authorization can terminate its session');
  await ended.body?.cancel();
  const resumed = await direct(session, '', 'GET');
  assert.equal(resumed.status, 404, 'a terminated transport session cannot resume');
  await resumed.body?.cancel();
  console.log('Real Worker MCP initialize, tool discovery, guide call, element limit and body limit passed.');
  console.log('Real Worker transport authorization isolation passed for warm and cold sessions, request methods and alternate addresses.');
} finally {
  await Promise.allSettled([client.close(), secondClient.close()]);
  await stop();
  await rm(state, { recursive: true, force: true });
}
