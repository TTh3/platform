import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  _electron,
  type Browser,
  chromium,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from '@playwright/test';
import ts from 'typescript';
import WebSocket from 'ws';
import { PAUSED } from '../src/main/mcp.js';
import { defaultUserData } from '../src/stdio/proxy.mjs';

const here = new URL('.', import.meta.url);
// The SDK bridge source from this repo, compiled on the fly: the test page runs the real code.
const SDK_BRIDGE = new URL('../../packages/sdk/src/bridge.ts', here);
const SHOTS = process.env.FAS_SHOTS_DIR ?? 'test-results/shots';

let fixture: Server;
let fixtureOrigin: string;
let port: number;
let userData: string;
let electron: ElectronApplication;
let home: Page;
let browser: Browser;
let mcp: Client;
let token: string;
// Stand-ins for the AI clients' configs: tests never touch the real ones.
let claudeHome: string;
let desktopConfig: string;
let claudeLog: string;

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function serveFixture(): Promise<Server> {
  const bridge = ts.transpileModule(readFileSync(SDK_BRIDGE, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const page = readFileSync(new URL('fixture/index.html', here), 'utf8');
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/bridge.js')
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(bridge);
    else if (path === '/') res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    else res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function connect(authToken: string) {
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${authToken}` } },
    }),
  );
  return client;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await mcp.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]!.text;
  return { text, isError: Boolean(result.isError) };
}

const openApps = async () => JSON.parse((await call('list_open_apps')).text);

test.beforeAll(async () => {
  fixture = await serveFixture();
  fixtureOrigin = `http://localhost:${(fixture.address() as AddressInfo).port}`;
  port = await freePort();
  userData = mkdtempSync(join(tmpdir(), 'fas-desktop-e2e-'));
  const clients = mkdtempSync(join(tmpdir(), 'fas-desktop-e2e-clients-'));
  claudeHome = join(clients, 'home');
  mkdirSync(join(claudeHome, '.claude-work'), { recursive: true });
  writeFileSync(join(claudeHome, '.claude.json'), JSON.stringify({ numStartups: 1 }));
  writeFileSync(join(claudeHome, '.claude-work', '.claude.json'), '{}');
  mkdirSync(join(clients, 'Claude'));
  desktopConfig = join(clients, 'Claude', 'claude_desktop_config.json');
  writeFileSync(desktopConfig, JSON.stringify({ mcpServers: { other: { command: 'other-mcp' } } }));
  claudeLog = join(clients, 'claude.log');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAS_DESKTOP_PORT: String(port),
    FAS_DESKTOP_USER_DATA: userData,
    FAS_DEV_APP_ORIGIN: fixtureOrigin,
    FAS_DESKTOP_CLAUDE_DESKTOP_CONFIG: desktopConfig,
    FAS_DESKTOP_CLAUDE_CLI: new URL('fixture/fake-claude.mjs', here).pathname,
    FAS_DESKTOP_CLAUDE_HOME: claudeHome,
    FAS_FAKE_CLAUDE_LOG: claudeLog,
  };
  // Whatever profile this test runs under must not leak into the app.
  delete env.CLAUDE_CONFIG_DIR;
  electron = await _electron.launch({
    args: ['.'],
    cwd: new URL('..', here).pathname,
    env: env as Record<string, string>,
  });
  home = await electron.firstWindow();
  await home.getByTestId('profile-summary').click();
  await expect(home.getByTestId('status')).toHaveText('AI access is on');
  token = readFileSync(join(userData, 'mcp-token'), 'utf8');
  mcp = await connect(token);
  // evil.test resolves to the fixture server, so a real page can try from a foreign origin.
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP evil.test 127.0.0.1'] });
});

test.afterAll(async () => {
  await mcp?.close();
  await browser?.close();
  await electron?.close();
  fixture?.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(join(claudeHome, '..'), { recursive: true, force: true });
});

const client = (id: string) => home.getByTestId(`client-${id}`);
const setTheme = (theme: string) =>
  home.evaluate((t) => {
    if (t === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
  }, theme);

test('Home lists apps while profile holds connection settings, in light and dark', async () => {
  await home.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(home.getByRole('heading', { name: 'All apps', exact: true })).toBeVisible();
  await expect(home.getByRole('heading', { name: 'Connect any AI via MCP' })).toHaveCount(0);
  await expect(home.getByRole('checkbox', { name: /Open at login/ })).toHaveCount(0);
  await home.screenshot({ path: join(SHOTS, 'home-catalogue.png'), fullPage: true });
  await home.getByTestId('profile-summary').click();
  await expect(client('claude-code')).toContainText('Not connected');
  await expect(client('claude-desktop')).toContainText('Not connected');
  await expect(client('claude-code').getByRole('button', { name: 'Connect' })).toBeEnabled();
  await expect(home.getByText('No apps connected')).toBeVisible();
  await expect(home.getByRole('heading', { name: 'Connect any AI via MCP' })).toBeVisible();
  await expect(home.getByRole('button', { name: 'Copy URL', exact: true })).toBeVisible();
  expect(await home.locator('body').textContent()).not.toContain(token);
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    await home.screenshot({ path: join(SHOTS, `home-${theme}.png`), fullPage: true });
  }
});

test('generic MCP settings connect over HTTP and stdio without exposing the token in the page', async () => {
  const previousClipboard = await electron.evaluate(({ clipboard }) => clipboard.readText());
  const copied = () => electron.evaluate(({ clipboard }) => clipboard.readText());
  let http: Client | undefined;
  let stdio: Client | undefined;
  try {
    await home.getByRole('button', { name: 'Copy URL', exact: true }).click();
    await expect(home.getByRole('status')).toHaveText('Server URL copied.');
    const url = await copied();
    expect(url).toBe(`http://127.0.0.1:${port}/mcp`);
    await home.getByRole('button', { name: 'Copy token', exact: true }).click();
    await expect(home.getByRole('status')).toHaveText('Access token copied.');
    expect(await copied()).toBe(token);
    await home.getByRole('button', { name: 'Copy header value', exact: true }).click();
    await expect(home.getByRole('status')).toHaveText('Authorization header value copied.');
    http = new Client({ name: 'generic-http', version: '1.0.0' });
    await http.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: await copied() } },
      }),
    );
    expect((await http.listTools()).tools.map((t) => t.name)).toContain('list_open_apps');
    expect((await http.callTool({ name: 'list_open_apps', arguments: {} })).isError).not.toBe(true);
    await home.getByText('stdio — command or JSON configuration', { exact: true }).click();
    await home.getByRole('button', { name: 'Copy stdio configuration' }).click();
    await expect(home.getByRole('status')).toHaveText('stdio configuration copied.');
    const config = await copied();
    expect(config).not.toContain(token);
    expect(await home.getByTestId('stdio-config').textContent()).toBe(config);
    stdio = new Client({ name: 'generic-stdio', version: '1.0.0' });
    await stdio.connect(
      new StdioClientTransport(JSON.parse(config).mcpServers['freeappstore-desktop']),
    );
    expect((await stdio.callTool({ name: 'list_open_apps', arguments: {} })).isError).not.toBe(
      true,
    );
    await home.screenshot({ path: join(SHOTS, 'generic-mcp.png'), fullPage: true });
    await home.getByText('stdio — command or JSON configuration', { exact: true }).click();
    expect(await home.locator('body').textContent()).not.toContain(token);
    expect(JSON.stringify(await home.evaluate(() => window.fasDesktop.state()))).not.toContain(
      token,
    );
  } finally {
    await http?.close();
    await stdio?.close();
    await electron.evaluate(
      ({ clipboard }, value) => clipboard.writeText(value),
      previousClipboard,
    );
  }
});

test('Connect and Disconnect Claude Desktop and Claude Code, keeping their other settings', async () => {
  await client('claude-desktop').getByRole('button', { name: 'Connect' }).click();
  await expect(client('claude-desktop')).toContainText('Connected');
  const config = JSON.parse(readFileSync(desktopConfig, 'utf8'));
  expect(Object.keys(config.mcpServers)).toEqual(['other', 'freeappstore-desktop']);
  const entry = config.mcpServers['freeappstore-desktop'];
  expect(entry.command).toBe(await electron.evaluate(() => process.execPath));
  expect(entry.args).toEqual([new URL('../dist/stdio/main.mjs', here).pathname]);
  expect(entry.env).toMatchObject({
    ELECTRON_RUN_AS_NODE: '1',
    FAS_DESKTOP_USER_DATA: userData,
    FAS_DESKTOP_PORT: String(port),
  });
  // No token anywhere in a client config.
  expect(readFileSync(desktopConfig, 'utf8')).not.toContain(token);

  await client('claude-code').getByRole('button', { name: 'Connect' }).click();
  await expect(client('claude-code')).toContainText('Connected in ~/.claude.json, ~/.claude-work');
  const calls = readFileSync(claudeLog, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  expect(calls.map((c) => [c.args.slice(0, 5).join(' '), c.configDir])).toEqual([
    ['mcp add-json --scope user freeappstore-desktop', null],
    ['mcp add-json --scope user freeappstore-desktop', join(claudeHome, '.claude-work')],
  ]);
  expect(JSON.parse(calls[0].args[5])).toEqual({ type: 'stdio', ...entry });
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    await home.screenshot({
      path: join(SHOTS, `home-clients-connected-${theme}.png`),
      fullPage: true,
    });
  }

  await client('claude-code').getByRole('button', { name: 'Disconnect' }).click();
  await expect(client('claude-code')).toContainText('Not connected');
  expect(JSON.parse(readFileSync(join(claudeHome, '.claude.json'), 'utf8'))).toEqual({
    numStartups: 1,
    mcpServers: {},
  });
});

test('the stdio entry works with a real MCP client launching the app binary in node mode', async () => {
  // Exactly what Claude Desktop would run, from the config Connect wrote.
  const entry = JSON.parse(readFileSync(desktopConfig, 'utf8')).mcpServers['freeappstore-desktop'];
  const stdio = new Client({ name: 'e2e-stdio', version: '1.0.0' });
  await stdio.connect(
    new StdioClientTransport({
      command: entry.command,
      args: entry.args,
      env: { ...entry.env, PATH: process.env.PATH ?? '' },
      stderr: 'pipe',
    }),
  );
  const { tools } = await stdio.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    'app_call',
    'app_tools',
    'list_open_apps',
    'open_app',
  ]);
  const result = await stdio.callTool({ name: 'list_open_apps', arguments: {} });
  expect((result.content as { text: string }[])[0]!.text).toBe('[]');
  // Still the one GUI: the node-mode process opened no window of its own.
  expect(electron.windows()).toHaveLength(1);
  await stdio.close();

  // The proxy's default profile is where Electron keeps userData.
  const [appData, name] = await electron.evaluate(({ app }) => [
    app.getPath('appData'),
    app.getName(),
  ]);
  expect(defaultUserData()).toBe(join(appData!, name!));

  await client('claude-desktop').getByRole('button', { name: 'Disconnect' }).click();
  await expect(client('claude-desktop')).toContainText('Not connected');
  expect(JSON.parse(readFileSync(desktopConfig, 'utf8'))).toEqual({
    mcpServers: { other: { command: 'other-mcp' } },
  });
});

test('Pause makes every tool fail with the paused message; Resume brings it back', async () => {
  const tab = await browser.newPage();
  await tab.goto(`${fixtureOrigin}/?app=toyweb&ws=ws://127.0.0.1:${port}/bridge`);
  await expect.poll(async () => (await openApps()).length).toBe(1);
  const echo = () => call('app_call', { app_id: 'toyweb', tool: 'echo', args: { text: 'hi' } });

  await home.getByRole('button', { name: 'Pause AI access' }).click();
  await expect(home.getByTestId('status')).toHaveText('AI access is paused');
  expect(await echo()).toEqual({ isError: true, text: PAUSED });
  expect(await call('list_open_apps')).toEqual({ isError: true, text: PAUSED });
  expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))).toMatchObject({
    paused: true,
  });
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    await home.screenshot({ path: join(SHOTS, `home-paused-${theme}.png`) });
  }

  await home.getByRole('button', { name: 'Resume AI access' }).click();
  await expect(home.getByTestId('status')).toHaveText('AI access is on');
  const resumed = await echo();
  expect(resumed.isError).toBe(false);
  expect(JSON.parse(resumed.text)).toEqual({ echoed: 'hi', where: 'browser' });
  await tab.close();
  await expect.poll(openApps).toEqual([]);
});

test('Open at login is on by default and the toggle persists (no login item in dev)', async () => {
  const toggle = home.getByRole('checkbox', { name: /Open at login/ });
  await expect(toggle).toBeChecked();
  // A controlled checkbox: it follows the state the main process pushes back.
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))).toMatchObject({
    openAtLogin: false,
  });
  // Dev builds and test profiles never register a real login item.
  expect(await electron.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)).toBe(false);
  await toggle.click();
  await expect(toggle).toBeChecked();
});

test('closing the window hides it and the server keeps answering', async () => {
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect
    .poll(() =>
      electron.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w) => w.isVisible()),
      ),
    )
    .toEqual([false]);
  expect(await openApps()).toEqual([]);
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());
  await expect(home.getByTestId('status')).toBeVisible();
});

test('Home lists apps from registry.json (needs the network)', async () => {
  await home.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(home.getByRole('button', { name: 'Open' }).first()).toBeVisible({ timeout: 15_000 });
  await home.screenshot({ path: join(SHOTS, 'store-dark.png') });
  // Sort (#834): A–Z orders the names, and the choice survives leaving the page.
  const sort = home.getByLabel('Sort');
  await expect(sort).toHaveValue('newest');
  await sort.selectOption('az');
  const names = await home.locator('li .font-bold').allTextContents();
  expect(names).toEqual(
    [...names].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }),
    ),
  );
  await home.getByTestId('profile-summary').click();
  await home.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(home.getByLabel('Sort')).toHaveValue('az');
  await home.getByRole('button', { name: 'Home', exact: true }).click();
});

test('Home filters by category, pins favourites and lists recent apps (#840, needs the network)', async () => {
  await home.getByRole('button', { name: 'Home', exact: true }).click();
  const cards = home.getByTestId('store-app');
  await expect(cards.first()).toBeVisible({ timeout: 15_000 });

  // A category chip shows only that category's apps; All brings the rest back.
  const chips = home.getByRole('group', { name: 'Category' }).getByRole('button');
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
  const all = await cards.count();
  const category = (await chips.nth(1).textContent())!;
  await chips.nth(1).click();
  await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true');
  const categories = await cards.locator('div.text-xs').allTextContents();
  expect(categories.length).toBeLessThan(all);
  expect(new Set(categories)).toEqual(new Set([category]));
  await chips.first().click();
  await expect(cards).toHaveCount(all);

  // The star pins an app to the top, kept by the main process.
  const last = cards.last();
  const name = (await last.locator('.font-bold').textContent())!;
  await last.getByRole('button', { name: `Favourite ${name}` }).click();
  await expect(cards.first().locator('.font-bold')).toHaveText(name);
  await expect(cards.first().getByRole('button', { name: `Favourite ${name}` })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(
    JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).favoriteApps,
  ).toHaveLength(1);
  // Voting opens the app on the storefront, where the user is signed in.
  await expect(cards.first().getByRole('link', { name: /^Vote for / })).toHaveAttribute(
    'href',
    /^https:\/\/freeappstore\.online\/\?app=/,
  );

  // Opening it puts it in Recent.
  await expect(home.getByRole('button', { name: 'Clear recently used', exact: true })).toHaveCount(
    0,
  );
  await cards.first().getByRole('button', { name: 'Open' }).click();
  await expect(
    home.getByRole('button', { name: 'Clear recently used', exact: true }),
  ).toBeVisible();
  await expect(home.getByRole('button', { name: `Open ${name}`, exact: true })).toBeVisible();
  await home.screenshot({ path: join(SHOTS, 'store-extras-dark.png') });
  await expect.poll(() => electron.windows().length).toBe(2);
  await electron
    .windows()
    .find((w) => w !== home)!
    .close();
  await expect.poll(openApps).toEqual([]);

  await cards
    .first()
    .getByRole('button', { name: `Favourite ${name}` })
    .click();
  await expect(cards.first().locator('.font-bold')).not.toHaveText(name);
  await home.getByRole('button', { name: 'Home', exact: true }).click();
});

test('What’s new shows this version’s release notes (#839, needs the network)', async () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', here), 'utf8'));
  await home.getByTestId('profile-summary').click();
  await expect(
    home.getByText('Development build: installed builds check for updates.'),
  ).toBeVisible();
  await home.getByRole('button', { name: "What's new" }).click();
  const notes = home.getByRole('region', { name: `Version ${version}` });
  // The version labels the region; published notes need not repeat it in their body.
  await expect(notes.getByTestId('release-notes')).toHaveText(/\S/, { timeout: 15_000 });
  await home.getByRole('button', { name: 'Home', exact: true }).click();
});

test('the token file is private to the user', async () => {
  const { statSync } = await import('node:fs');
  expect(statSync(join(userData, 'mcp-token')).mode & 0o777).toBe(0o600);
});

test('list_open_apps starts empty', async () => {
  expect(await openApps()).toEqual([]);
});

test('a browser tab exposes tools over the WebSocket', async () => {
  const tab = await browser.newPage();
  await tab.goto(`${fixtureOrigin}/?app=toyweb&ws=ws://127.0.0.1:${port}/bridge`);
  await expect(tab.locator('#status')).toHaveText('connected');
  await expect
    .poll(openApps)
    .toEqual([{ app_id: 'toyweb', title: 'Toy app', source: 'browser', tools: ['echo'] }]);
  const tools = JSON.parse((await call('app_tools', { app_id: 'toyweb' })).text);
  expect(tools[0]).toMatchObject({ name: 'echo', inputSchema: { required: ['text'] } });
  const result = await call('app_call', { app_id: 'toyweb', tool: 'echo', args: { text: 'hi' } });
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text)).toEqual({ echoed: 'hi', where: 'browser' });
  await tab.close();
  await expect.poll(openApps).toEqual([]);
});

test('open_app opens a desktop window whose tools go over IPC, under the window’s own app id', async () => {
  const opened = await call('open_app', { app_id: 'toy' });
  expect(opened.text).toBe('toy is open. Tools: echo. Call app_tools for their schemas.');
  // The page claimed "impostor"; the desktop registers it as the app its window was opened for.
  expect(await openApps()).toEqual([
    { app_id: 'toy', title: 'Toy app', source: 'desktop', tools: ['echo'] },
  ]);
  const tools = JSON.parse((await call('app_tools', { app_id: 'toy' })).text);
  expect(tools.map((t: { name: string }) => t.name)).toEqual(['echo']);
  const result = await call('app_call', { app_id: 'toy', tool: 'echo', args: { text: 'yo' } });
  expect(JSON.parse(result.text)).toEqual({ echoed: 'yo', where: 'desktop' });

  // The window is sandboxed, isolated and only has the bridge.
  const appWindow = electron.windows().find((w) => w !== home)!;
  expect(
    await appWindow.evaluate(() => ({
      require: typeof (globalThis as { require?: unknown }).require,
      process: typeof (globalThis as { process?: unknown }).process,
      bridge: Object.keys((globalThis as { fasDesktopBridge?: object }).fasDesktopBridge ?? {}),
    })),
  ).toEqual({ require: 'undefined', process: 'undefined', bridge: ['send', 'onMessage'] });

  await home.getByTestId('profile-summary').click();
  await expect(home.getByText('Desktop window')).toBeVisible();
  await home.getByRole('button', { name: 'Activity' }).click();
  await expect(home.getByText('echo', { exact: false }).first()).toBeVisible();
  await home.screenshot({ path: join(SHOTS, 'activity-dark.png') });
  await home.getByRole('button', { name: 'Home', exact: true }).click();
  await home.screenshot({ path: join(SHOTS, 'home-connected-dark.png') });

  await appWindow.close();
  await expect.poll(openApps).toEqual([]);
  const closed = await call('app_call', { app_id: 'toy', tool: 'echo', args: { text: 'x' } });
  expect(closed).toEqual({
    isError: true,
    text: "toy isn't open: call open_app or open https://toy.freeappstore.online and turn on Allow AI access.",
  });
});

test('MCP refuses no token, a wrong token, and requests with an Origin', async () => {
  const post = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }).then((r) => r.status);
  expect(await post({})).toBe(401);
  expect(await post({ authorization: 'Bearer wrong' })).toBe(401);
  expect(await post({ authorization: `Bearer ${token}`, origin: 'https://evil.com' })).toBe(403);
  await expect(connect('wrong')).rejects.toThrow();
  // A web page can't reach it either: the browser sends an Origin.
  const page = await browser.newPage();
  await page.goto(fixtureOrigin);
  const status = await page.evaluate(
    async ([url, auth]) =>
      fetch(url!, { method: 'POST', headers: { authorization: auth! }, body: '{}' })
        .then((r) => r.status)
        .catch(() => 0),
    [`http://127.0.0.1:${port}/mcp`, `Bearer ${token}`],
  );
  expect(status).not.toBe(200);
  await page.close();
});

test('the bridge refuses foreign origins and apps claiming another id', async () => {
  const bridge = `ws://127.0.0.1:${port}/bridge`;
  const refused = (origin: string) =>
    new Promise<number>((resolve) => {
      const ws = new WebSocket(bridge, { headers: { origin } });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => {
        resolve(101);
        ws.close();
      });
      ws.on('error', () => {});
    });
  expect(await refused('https://evil.com')).toBe(403);
  expect(await refused('https://freeappstore.online.evil.com')).toBe(403);

  const ws = new WebSocket(bridge, {
    headers: { origin: 'https://spreadsheet.freeappstore.online' },
  });
  await new Promise((resolve) => ws.on('open', resolve));
  const closed = new Promise<[number, string]>((resolve) =>
    ws.on('close', (code, reason) => resolve([code, reason.toString()])),
  );
  ws.send(JSON.stringify({ type: 'register', appId: 'notes', title: 'x', tools: [] }));
  expect(await closed).toEqual([1008, 'This page is spreadsheet, not notes.']);
  expect(await openApps()).toEqual([]);

  // A real page on a foreign origin: the browser's own Origin header gets it refused.
  const fixturePort = (fixture.address() as AddressInfo).port;
  const page = await browser.newPage();
  await page.goto(`http://evil.test:${fixturePort}/?app=toyweb&ws=${bridge}`);
  await expect(page.locator('#status')).toHaveText('connecting');
  await page.waitForTimeout(2500);
  await expect(page.locator('#status')).toHaveText('connecting');
  expect(await openApps()).toEqual([]);
  await page.close();
});
