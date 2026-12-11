import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const requireMcp = createRequire(new URL('../../workers/mcp/package.json', import.meta.url));
const { Client } = await import(
  pathToFileURL(requireMcp.resolve('@modelcontextprotocol/sdk/client/index.js'))
);
const { StreamableHTTPClientTransport } = await import(
  pathToFileURL(requireMcp.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js'))
);
const requireBrowser = createRequire(new URL('../../packages/e2e/package.json', import.meta.url));
const { chromium, webkit } = requireBrowser('@playwright/test');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const CALLBACK_ERRORS = new Set([
  'missing nonce, state or code',
  'invalid or expired nonce',
  'invalid OAuth request',
  'state mismatch',
  'this sign-in was started in a different browser — start again',
  'could not redeem the sign-in code — start again',
  'could not reach FreeAppStore to finish signing in — try connecting again in a moment',
  'invalid session',
]);
const responseClass = (body) =>
  body.trim() === '404 Not Found'
    ? 'Hono404NotFound'
    : /\b1042\b/.test(body)
      ? 'Cloudflare1042'
      : `unknown(${new TextEncoder().encode(body).length} bytes)`;

async function propagationGet(url, init, label) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(url, init);
    if (response.status !== 404) return response;
    const body = await response.text();
    if (attempt === 3) assert.fail(`${label} HTTP 404 ${responseClass(body)}`);
    // A GET returning404 did not enter the OAuth callback handler. Never retry
    // app operations, consumed OAuth codes, consent decisions or token exchanges.
    await delay(2000 * (attempt + 1));
  }
}

export async function sessionToken(key, aud, uid = 'gh:963') {
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(
    JSON.stringify({ uid, aud, iss: 'fas', iat: now, exp: now + 1800 }),
  ).toString('base64url');
  const signing = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = Buffer.from(
    await crypto.subtle.sign('HMAC', signing, new TextEncoder().encode(body)),
  ).toString('base64url');
  return `${body}.${sig}`;
}

// Exercises the production OAuth provider, PKCE and consent. Only external
// GitHub sign-in is replaced by the isolated canary identity provider.
async function oauth(api, mcp, secret, scope) {
  const redirect = 'http://127.0.0.1:9876/callback';
  let client;
  for (let attempt = 0; attempt < 3; attempt++) {
    const registration = await fetch(`${mcp}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'FAS runtime validation',
        redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    });
    const body = await registration.text();
    if (registration.status === 404 && attempt < 2) {
      // Newly deployed workers.dev routes can propagate after discovery is up.
      // Retry registration only: no app operation or OAuth code is replayed.
      await delay(2000 * (attempt + 1));
      continue;
    }
    assert(
      registration.ok,
      `client registration HTTP ${registration.status} ${responseClass(body)}`,
    );
    client = JSON.parse(body);
    break;
  }
  const verifier =
    crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const challenge = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  ).toString('base64url');
  const query = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope,
    state: 'runtime-validation',
    resource: `${mcp}/mcp`,
  });
  const auth = await propagationGet(
    `${mcp}/authorize?${query}`,
    { redirect: 'manual' },
    'authorization',
  );
  assert.equal(auth.status, 302, 'authorization redirects to sign-in');
  const cookie = auth.headers.get('set-cookie')?.split(';')[0];
  assert(cookie, 'flow cookie exists');
  const login = new URL(auth.headers.get('location'));
  assert.equal(login.origin, api);
  const signedIn = await fetch(`${api}/canary/login`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      return_to: login.searchParams.get('return_to'),
      code_challenge: login.searchParams.get('code_challenge'),
    }),
  });
  assert(signedIn.ok, `canary identity HTTP ${signedIn.status}`);
  const delivery = await signedIn.json();
  assert.equal(delivery.ok, true);
  const consent = await propagationGet(
    delivery.url,
    { headers: { Cookie: cookie }, redirect: 'manual' },
    'consent callback',
  );
  const html = await consent.text();
  assert.equal(
    consent.status,
    200,
    `real OAuth consent page: ${CALLBACK_ERRORS.has(html.trim()) ? html.trim() : 'unrecognized response'}`,
  );
  assert(html.includes('Allow access') || html.includes('Allow '), 'consent text exists');
  const nonce = new URL(delivery.url).searchParams.get('nonce');
  const allowed = await fetch(`${mcp}/callback`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ nonce, decision: 'allow' }),
    redirect: 'manual',
  });
  assert.equal(allowed.status, 302, 'explicit consent accepted');
  const target = new URL(allowed.headers.get('location'));
  const response = await fetch(`${mcp}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      redirect_uri: redirect,
      code: target.searchParams.get('code'),
      code_verifier: verifier,
      resource: `${mcp}/mcp`,
    }),
  });
  assert(response.ok, `OAuth token HTTP ${response.status}`);
  return (await response.json()).access_token;
}

const fixture = (
  api,
  token,
  label,
) => `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Runtime validation pantry</title>
<body><h1>Pantry</h1><p>AI access shares selected tool results with your connected assistant.</p><button id="activate">Allow AI access</button><button id="stop">Stop AI access</button><button id="available">Remember while-open AI access</button><p id="status">off</p><p id="items">[]</p>
<script type="module">
import { Runtime } from '/sdk/runtime.js';
let session;
let relaySocket;
let socketCreations = 0;
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket { constructor(...args) { super(...args); relaySocket=this; socketCreations++; } };
const authListeners = new Set();
const auth = { user: { id: 'gh:963' }, token: ${JSON.stringify(token)}, onChange(fn) { authListeners.add(fn); fn(this.user); return () => authListeners.delete(fn); } };
const runtime = new Runtime('e2e', ${JSON.stringify(api)}, auth);
let items = [];
let handlerCalls = 0;
const heldReads = [];
function save() { localStorage.setItem('items', JSON.stringify(items)); document.querySelector('#items').textContent = JSON.stringify(items); }
const tools = [
  {name:'read_items',description:'Read pantry items.',inputSchema:{type:'object',properties:{},additionalProperties:false},readOnly:true,destructive:false,handler:()=>items},
  {name:'add_item',description:'Add a pantry item.',inputSchema:{type:'object',properties:{name:{type:'string',minLength:1,maxLength:64}},required:['name'],additionalProperties:false},readOnly:false,destructive:false,handler:({name})=>{items.push(name);save();return {count:items.length};}},
  {name:'clear_items',description:'Remove all pantry items.',inputSchema:{type:'object',properties:{},additionalProperties:false},readOnly:false,destructive:true,handler:()=>{items=[];save();return {count:0};}},
  {name:'held_read',description:'Validation-only read awaiting explicit test release.',inputSchema:{type:'object',properties:{},additionalProperties:false},readOnly:true,destructive:false,handler:()=>new Promise(resolve=>heldReads.push(resolve))},
  {name:'slow_write',description:'Validation-only delayed acknowledgement.',inputSchema:{type:'object',properties:{},additionalProperties:false},readOnly:false,destructive:false,handler:async(_,ctx)=>{items.push('delayed');save();await new Promise(r=>setTimeout(r,11000));return {count:items.length};}}
];
const exposedTools=tools.map(tool=>({...tool,handler:(...args)=>{handlerCalls++;return tool.handler(...args);}}));
document.querySelector('#activate').onclick=()=>{session?.stop();session=runtime.expose({label:${JSON.stringify(label)},tools:exposedTools,onStatus:(s)=>{document.querySelector('#status').textContent=s;}});};
document.querySelector('#available').onclick=()=>{session?.stop();session=runtime.keepAvailable({accountId:auth.user.id,label:${JSON.stringify(label)},tools:exposedTools,onStatus:(s)=>{document.querySelector('#status').textContent=s;}});};
document.querySelector('#stop').onclick=()=>session?.stop();
window.runtimeSession=()=>({id:session?.sessionId,status:session?.status,error:session?.error?.code,handlerCalls,socketCreations,heldReads:heldReads.length});
window.runtimeSignOut=()=>{auth.user=null;auth.token=null;for(const listener of authListeners)listener(null);};
window.runtimeReleaseReads=()=>{for(const release of heldReads.splice(0))release({released:true});};
window.runtimeDisconnect=()=>relaySocket?.close(1000,'Validation transport disconnect');
</script></body></html>`;

export async function exercise({ api, mcp, secret, key, remote = false }) {
  // Local mode uses the real API origin to avoid browser local-network/mixed-
  // content policy interfering with the SDK test. Only HTML/modules are mocked;
  // every /v1 request and WebSocket reaches the real Worker unchanged.
  const fixtureOrigin = remote ? 'https://e2e.freeappstore.online' : new URL(api).origin;
  const report = {
    startedAt: new Date().toISOString(),
    phases: [],
    checks: [],
    browsers: [],
    browserNetwork: [],
    limitations: [
      'Chromium DevTools debugger suspension tests paused JavaScript, not physical iOS background suspension.',
      'True slow-consumer streaming backpressure remains unverified: a bounded 12 KiB result can be buffered without blocking the server. No inference is made from simply leaving a fetch body unread.',
    ],
  };
  const client = new Client({ name: 'fas-runtime-canary', version: '1.0.0' });
  const readClient = new Client({ name: 'fas-runtime-read-canary', version: '1.0.0' });
  const writeClient = new Client({ name: 'fas-runtime-write-canary', version: '1.0.0' });
  const legacyClient = new Client({ name: 'fas-runtime-legacy-canary', version: '1.0.0' });
  const resources = [];
  const pageNetwork = new WeakMap();
  let admittedActivations = 0;
  const check = (name) => {
    report.checks.push(name);
    console.log(`PASS ${name}`);
  };
  const phase = async (name, task) => {
    const start = Date.now();
    const result = await task();
    report.phases.push({
      name,
      start: new Date(start).toISOString(),
      end: new Date().toISOString(),
      wallMs: Date.now() - start,
    });
    return result;
  };
  const call = (c, name, args = {}) => c.callTool({ name, arguments: args });
  const unpack = (result) => {
    assert(!result.isError, result.content?.[0]?.text ?? 'MCP error');
    return JSON.parse(result.content[0].text);
  };
  try {
    const access = await oauth(api, mcp, secret, 'app_read app_write app_destructive');
    const readAccess = await oauth(api, mcp, secret, 'app_read');
    const writeAccess = await oauth(api, mcp, secret, 'app_read app_write');
    const legacyAccess = await oauth(api, mcp, secret, 'read write runtime');
    for (const [c, token] of [
      [client, access],
      [readClient, readAccess],
      [writeClient, writeAccess],
      [legacyClient, legacyAccess],
    ])
      await c.connect(
        new StreamableHTTPClientTransport(new URL(`${mcp}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      );
    check('real remote MCP OAuth PKCE and consent');
    assert.equal((await call(legacyClient, 'list_open_apps')).isError, true);
    check('publishing scopes do not grant runtime access');
    const tools = await client.listTools();
    for (const name of ['list_open_apps', 'app_tools', 'app_call'])
      assert(tools.tools.some((t) => t.name === name));
    const browser = await chromium.launch();
    resources.push(browser);
    const token = await sessionToken(key, 'e2e');
    async function pageFor(browserType, label) {
      const context = await browserType.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      resources.push(context);
      if (!remote && browserType.browserType().name() === 'chromium')
        await context.grantPermissions(['local-network-access'], { origin: fixtureOrigin });
      const page = await context.newPage();
      const attempts = { ticketRequests: 0, webSockets: 0 };
      pageNetwork.set(page, attempts);
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.origin === new URL(api).origin && url.pathname === '/v1/apps/e2e/runtime/ticket')
          attempts.ticketRequests++;
      });
      const network = (kind, value) => {
        if (report.browserNetwork.length >= 20) return;
        const detail = String(value)
          .replace(/(?:https?|wss?):\/\/[^\s'"<>]+/gi, '[url]')
          .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
          .replaceAll(token, '[redacted]')
          .replace(/\b[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{20,}\b/g, '[redacted]')
          .replace(/\s+/g, ' ')
          .slice(0, 300);
        report.browserNetwork.push({ kind, detail });
      };
      page.on('websocket', (socket) => {
        attempts.webSockets++;
        report.browserNetwork.push({ kind: 'websocket_created' });
        socket.on('socketerror', (error) => network('websocket_error', error));
      });
      page.on('console', (message) => {
        if (message.type() === 'error') network('console_error', message.text());
      });
      page.on('pageerror', (error) => network('page_error', `${error.name}: ${error.message}`));
      page.on('requestfailed', (request) => {
        const reason = request.failure()?.errorText;
        const code = typeof reason === 'string' ? /^net::ERR_[A-Z_]+$/.exec(reason)?.[0] : null;
        if (code) report.checks.push(`browser request failed: ${code}`);
      });
      await page.route(`${fixtureOrigin}/**`, async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.startsWith('/v1/')) return route.continue();
        if (path.startsWith('/sdk/')) {
          const name = path.slice(5);
          assert(/^[a-z-]+\.js$/.test(name));
          return route.fulfill({
            contentType: 'text/javascript',
            body: await readFile(resolve('packages/sdk/dist', name)),
          });
        }
        return route.fulfill({ contentType: 'text/html', body: fixture(api, token, label) });
      });
      await page.goto(`${fixtureOrigin}/`);
      await page.waitForFunction(() => typeof window.runtimeSession === 'function');
      assert.equal(await page.locator('#status').textContent(), 'off');
      await delay(150);
      assert.deepEqual(
        attempts,
        { ticketRequests: 0, webSockets: 0 },
        'constructing the SDK opens no background runtime connection',
      );
      return page;
    }
    async function waitUntilOpen(page) {
      await page.waitForFunction(
        () => ['open', 'closed', 'error'].includes(window.runtimeSession().status),
        null,
        { timeout: 20000 },
      );
      const state = await page.evaluate(() => window.runtimeSession());
      assert.equal(
        state.status,
        'open',
        `SDK activation ended with ${state.status}: ${state.error ?? 'no reason'}`,
      );
    }
    async function activate(page) {
      await page.click('#activate');
      await waitUntilOpen(page);
      admittedActivations++;
    }
    const phone = await pageFor(browser, 'Canary phone');
    // Check the exact backend boundary separately so the MCP's deliberately
    // generic transport error does not conceal a canary binding/bootstrap bug.
    const runtimeProbe = await fetch(`${api}/v1/runtime/apps`, {
      headers: { Authorization: `Bearer ${await sessionToken(key, 'console')}` },
    });
    const runtimeProbeText = await runtimeProbe.text();
    let runtimeProbeBody;
    try {
      runtimeProbeBody = JSON.parse(runtimeProbeText);
    } catch {
      assert.fail(`runtime backend probe HTTP ${runtimeProbe.status}: non-JSON response`);
    }
    assert(
      runtimeProbe.ok,
      `runtime backend probe HTTP ${runtimeProbe.status}: ${
        typeof runtimeProbeBody.error === 'string' && /^[a-z_]{1,80}$/.test(runtimeProbeBody.error)
          ? runtimeProbeBody.error
          : 'unrecognized error'
      }`,
    );
    assert.deepEqual(runtimeProbeBody, { sessions: [] });
    check('signed console backend discovery boundary');
    assert.equal(unpack(await call(client, 'list_open_apps')).sessions.length, 0);
    await activate(phone);
    let sessions = unpack(await call(client, 'list_open_apps')).sessions;
    assert.equal(sessions.length, 1);
    const target = { app_id: 'e2e', session_id: sessions[0].session_id };
    report.browsers.push('Chromium mobile viewport');
    check('explicit phone activation and authenticated discovery');
    const isolated = await fetch(`${api}/v1/runtime/apps`, {
      headers: { Authorization: `Bearer ${await sessionToken(key, 'console', 'gh:964')}` },
    });
    assert.equal((await isolated.json()).sessions.length, 0);
    check('different account cannot discover the phone');
    const catalog = unpack(await call(client, 'app_tools', target));
    assert(catalog.tools.some((tool) => tool.name === 'add_item' && tool.readOnly === false));
    await phase('active', async () => {
      unpack(
        await call(client, 'app_call', { ...target, tool: 'add_item', args: { name: 'milk' } }),
      );
      assert.equal(await phone.locator('#items').textContent(), '["milk"]');
      assert.deepEqual(
        unpack(await call(client, 'app_call', { ...target, tool: 'read_items', args: {} })).result,
        ['milk'],
      );
      assert.equal(
        (
          await call(readClient, 'app_call', {
            ...target,
            tool: 'add_item',
            args: { name: 'denied' },
          })
        ).isError,
        true,
      );
      assert.deepEqual(
        unpack(await call(readClient, 'app_call', { ...target, tool: 'read_items', args: {} }))
          .result,
        ['milk'],
      );
      assert.equal(
        (await call(writeClient, 'app_call', { ...target, tool: 'clear_items', args: {} })).isError,
        true,
      );
      assert.equal(
        (await call(client, 'app_call', { ...target, tool: 'add_item', args: { name: 123 } }))
          .isError,
        true,
      );
      assert.equal(await phone.locator('#items').textContent(), '["milk"]');
    });
    check('mutation updates phone UI and local persistence immediately');
    assert.equal(await phone.evaluate(() => localStorage.getItem('items')), '["milk"]');
    check('read-only and non-destructive grants enforce their boundaries');
    check('input validation prevents invalid mutations');
    const second = await pageFor(browser, 'Second phone');
    await activate(second);
    const secondTarget = {
      app_id: 'e2e',
      session_id: await second.evaluate(() => window.runtimeSession().id),
    };
    sessions = unpack(await call(client, 'list_open_apps')).sessions;
    assert.equal(sessions.length, 2);
    unpack(await call(client, 'app_call', { ...target, tool: 'add_item', args: { name: 'rice' } }));
    assert.equal(await second.locator('#items').textContent(), '[]');
    check('explicit session targeting leaves another local copy unchanged');
    await phase('concurrent_account_calls', async () => {
      const pending = [
        call(client, 'app_call', { ...target, tool: 'held_read', args: {} }),
        call(readClient, 'app_call', { ...secondTarget, tool: 'held_read', args: {} }),
      ];
      let results;
      try {
        await Promise.all(
          [phone, second].map((page) =>
            page.waitForFunction(() => window.runtimeSession().heldReads === 1, null, {
              timeout: 5000,
            }),
          ),
        );
        const prior = await phone.evaluate(() => window.runtimeSession().handlerCalls);
        const busy = await call(writeClient, 'app_call', {
          ...target,
          tool: 'read_items',
          args: {},
        });
        assert.equal(busy.isError, true);
        assert(busy.content[0].text.includes('runtime_busy_wait_for_pending_call'));
        assert.equal(
          await phone.evaluate(() => window.runtimeSession().handlerCalls),
          prior,
          'third in-flight account call reaches no handler',
        );
      } finally {
        await Promise.allSettled(
          [phone, second].map((page) => page.evaluate(() => window.runtimeReleaseReads())),
        );
        results = await Promise.allSettled(pending);
      }
      assert(results.every((result) => result.status === 'fulfilled'));
      for (const result of results)
        assert.deepEqual(unpack(result.value).result, { released: true });
    });
    check('two device calls share the account concurrency cap and a third executes no handler');
    await phase('suspended_phone', async () => {
      const before = await second.evaluate(() => window.runtimeSession().handlerCalls);
      const lifecycle = await second.context().newCDPSession(second);
      const started = Date.now();
      let pauseTimer;
      let pauseEvaluation;
      try {
        await lifecycle.send('Debugger.enable');
        await lifecycle.send('Debugger.setSkipAllPauses', { skip: false });
        const paused = new Promise((resolve, reject) => {
          lifecycle.once('Debugger.paused', () => resolve());
          pauseTimer = setTimeout(
            () => reject(new Error('The canary page did not enter debugger suspension')),
            5000,
          );
        });
        // An idle page may execute no next statement for Debugger.pause to stop.
        // Execute a real breakpoint, and await its event rather than the evaluate
        // result (which intentionally cannot settle until execution resumes).
        pauseEvaluation = lifecycle.send('Runtime.evaluate', {
          expression: 'debugger; undefined',
          returnByValue: true,
          disableBreaks: false,
        });
        pauseEvaluation.catch(() => {});
        await paused;
        clearTimeout(pauseTimer);
        const unavailable = await call(client, 'app_call', {
          ...secondTarget,
          tool: 'add_item',
          args: { name: 'must-not-run-after-thaw' },
        });
        assert.equal(unavailable.isError, true);
        const unknown = /unknown|may already/i.test(unavailable.content[0].text);
        assert(
          unknown || /No app operation was executed/i.test(unavailable.content[0].text),
          'unavailable phone reports an honest outcome',
        );
        assert(Date.now() - started <= 20000, 'suspended phone response wait is bounded');
        report.suspendedPhone = {
          mechanism: 'Chromium DevTools debugger suspension',
          outcome: unknown ? 'unknown' : 'not_executed',
          waitMs: Date.now() - started,
        };
        // Let the server's absolute deadline become stale on the browser clock
        // before thawing; a response timeout alone is not clock synchronization.
        await delay(1000);
      } finally {
        clearTimeout(pauseTimer);
        await lifecycle.send('Debugger.resume').catch(() => {});
        await lifecycle.send('Debugger.disable').catch(() => {});
        await lifecycle.detach();
        await pauseEvaluation?.catch(() => {});
      }
      await delay(250);
      assert.equal(
        await second.evaluate(() => window.runtimeSession().handlerCalls),
        before,
        'expired suspended-page command never starts after execution resumes',
      );
      assert.equal(await second.locator('#items').textContent(), '[]');
    });
    check(
      'a debugger-suspended phone fails within its response bound and executes no expired command after resume',
    );
    await phase('transport_disconnect', async () => {
      const before = await second.evaluate(() => window.runtimeSession());
      const attempts = { ...pageNetwork.get(second) };
      await second.evaluate(() => window.runtimeDisconnect());
      await second.waitForFunction(() => window.runtimeSession().status === 'closed', null, {
        timeout: 5000,
      });
      const started = Date.now();
      const disconnected = await call(client, 'app_call', {
        ...secondTarget,
        tool: 'add_item',
        args: { name: 'must-not-queue-on-reconnect' },
      });
      assert.equal(disconnected.isError, true);
      assert(Date.now() - started <= 15000, 'disconnected phone response wait is bounded');
      await second.context().setOffline(true);
      await delay(100);
      await second.context().setOffline(false);
      await delay(1500);
      assert.deepEqual(
        pageNetwork.get(second),
        attempts,
        'network restoration creates no automatic activation or WebSocket',
      );
      const closed = await second.evaluate(() => window.runtimeSession());
      assert.equal(closed.status, 'closed');
      assert.equal(closed.socketCreations, before.socketCreations);
      assert.equal(closed.handlerCalls, before.handlerCalls);
      await activate(second);
      const reactivated = await second.evaluate(() => window.runtimeSession());
      assert.notEqual(
        reactivated.id,
        secondTarget.session_id,
        'manual activation has a new session identity',
      );
      assert.equal(
        reactivated.handlerCalls,
        before.handlerCalls,
        'reactivation replays no queued operation',
      );
      assert.equal(await second.locator('#items').textContent(), '[]');
      const stale = await call(client, 'app_call', {
        ...secondTarget,
        tool: 'read_items',
        args: {},
      });
      assert.equal(
        stale.isError,
        true,
        'the former session is not redirected to the newly activated local copy',
      );
      assert.deepEqual(
        unpack(
          await call(client, 'app_call', {
            app_id: 'e2e',
            session_id: reactivated.id,
            tool: 'read_items',
            args: {},
          }),
        ).result,
        [],
      );
      await second.click('#stop');
    });
    check(
      'transport loss closes access, restores no background connection and requires a new explicit activation',
    );
    check(
      'disconnected commands neither queue nor replay or redirect to a newly activated session',
    );
    await phase('connected_idle', () => delay(remote ? 65000 : 1500));
    unpack(await call(client, 'app_call', { ...target, tool: 'read_items', args: {} }));
    check('idle connection resumes without polling or replay');
    await phase('slow_mutation', async () => {
      const uncertain = await call(client, 'app_call', { ...target, tool: 'slow_write', args: {} });
      assert.equal(uncertain.isError, true);
      assert(/unknown|may already/i.test(uncertain.content[0].text));
      assert((await phone.locator('#items').textContent()).includes('delayed'));
    });
    check('lost acknowledgement reports unknown outcome without replay');
    await phone.click('#stop');
    await delay(100);
    assert.equal(
      (await call(client, 'app_call', { ...target, tool: 'add_item', args: { name: 'stopped' } }))
        .isError,
      true,
    );
    check('stopping access prevents further dispatch');
    const safari = await webkit.launch();
    resources.push(safari);
    const safariPhone = await pageFor(safari, 'WebKit phone');
    await activate(safariPhone);
    const safariTarget = {
      app_id: 'e2e',
      session_id: await safariPhone.evaluate(() => window.runtimeSession().id),
    };
    unpack(
      await call(client, 'app_call', { ...safariTarget, tool: 'add_item', args: { name: 'oats' } }),
    );
    assert.equal(await safariPhone.locator('#items').textContent(), '["oats"]');
    await safariPhone.evaluate(() => window.runtimeSignOut());
    await safariPhone.waitForFunction(() => window.runtimeSession().status === 'closed', null, {
      timeout: 1000,
    });
    assert.equal(
      (await call(client, 'app_call', { ...safariTarget, tool: 'read_items', args: {} })).isError,
      true,
    );
    report.browsers.push('WebKit mobile viewport');
    check('WebKit phone UI updates via remote MCP');
    check('phone sign-out revokes its live session');
    await phase('while_open_idle', async () => {
      await phone.click('#available');
      await waitUntilOpen(phone);
      admittedActivations++;
      const available = await phone.evaluate(() => window.runtimeSession());
      const before = { ...pageNetwork.get(phone) };
      // Real browser + real Worker: exceed manual two-minute idle expiry with no keepalive.
      await delay(125_000);
      assert.deepEqual(
        pageNetwork.get(phone),
        before,
        'idle availability sends no tickets or socket keepalives',
      );
      const listed = unpack(await call(client, 'list_open_apps')).sessions;
      const live = listed.find((s) => s.session_id === available.id);
      assert.equal(live?.mode, 'while-open');
      unpack(
        await call(client, 'app_call', {
          app_id: 'e2e',
          session_id: available.id,
          tool: 'read_items',
          args: {},
        }),
      );
      await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await phone.waitForFunction(() => window.runtimeSession().status === 'closed');
      await phone.evaluate(() => window.dispatchEvent(new Event('pageshow')));
      await waitUntilOpen(phone);
      admittedActivations++;
      const restored = await phone.evaluate(() => window.runtimeSession());
      assert.notEqual(
        restored.id,
        available.id,
        'restored page has a new explicit target identity',
      );
      assert.equal(
        restored.handlerCalls,
        available.handlerCalls + 1,
        'restoration does not replay an operation',
      );
      await phone.click('#stop');
    });
    check(
      'remembered while-open availability survives two idle minutes with no keepalive and restores safely after pagehide',
    );
    await phase('activation_burst', async () => {
      const initialItems = await phone.locator('#items').textContent();
      const initialHandlerCalls = await phone.evaluate(() => window.runtimeSession().handlerCalls);
      let lastAdmittedSession;
      const waitForNoSessions = async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const active = unpack(await call(client, 'list_open_apps')).sessions;
          if (active.length === 0) return;
          if (attempt === 2) assert.fail('stopped activation remains discoverable');
          await delay(50);
        }
      };
      await waitForNoSessions();
      // Earlier phases, including explicit reconnect, share this same bounded
      // admission budget. Only enough additional activations to fill it are sent.
      const remaining = 8 - admittedActivations;
      assert(
        remaining > 0 && remaining <= 5,
        'functional phases stay within the eight-admission canary budget',
      );
      for (let activation = 0; activation < remaining; activation++) {
        await activate(phone);
        lastAdmittedSession = await phone.evaluate(() => window.runtimeSession().id);
        await phone.click('#stop');
        await phone.waitForFunction(() => window.runtimeSession().status === 'closed', null, {
          timeout: 1000,
        });
        await waitForNoSessions();
      }
      await phone.click('#activate');
      await phone.waitForFunction(
        () => ['error', 'closed'].includes(window.runtimeSession().status),
        null,
        { timeout: 20000 },
      );
      const denied = await phone.evaluate(() => window.runtimeSession());
      assert.equal(denied.error, 'global_daily_activation_limit');
      assert.equal(denied.id, null, 'over-budget activation never becomes addressable');
      await waitForNoSessions();
      const unavailable = await call(client, 'app_call', {
        app_id: 'e2e',
        session_id: lastAdmittedSession,
        tool: 'add_item',
        args: { name: 'must-not-queue' },
      });
      assert.equal(unavailable.isError, true);
      await delay(100);
      assert.equal(await phone.locator('#items').textContent(), initialItems);
      assert.equal(
        await phone.evaluate(() => window.runtimeSession().handlerCalls),
        initialHandlerCalls,
        'activation burst and denied operation execute no app handlers',
      );
    });
    check('explicit activation burst stops at the global eight-per-day budget');
    check('over-budget activation neither exposes tools nor executes or queues an app operation');
    report.activationBudget = { limit: 8, admitted: admittedActivations };
    report.finishedAt = new Date().toISOString();
    return report;
  } catch (error) {
    // Preserve completed, content-free checks when a later boundary fails.
    error.runtimeEvidence = report;
    throw error;
  } finally {
    await Promise.allSettled([
      client.close(),
      readClient.close(),
      writeClient.close(),
      legacyClient.close(),
    ]);
    for (const resource of resources.reverse()) await resource.close().catch(() => {});
  }
}
