import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { serveBrowserPreview } from '../../../workers/host/src/browser-preview';
import type { Env } from '../../../workers/host/src/host';
import {
  APP_STARTER_CONFIG,
  getTemplateFiles,
  substituteAppName,
} from '../../cli/src/lib/starter-foundation';

const parent = 'https://console.freeappstore.online';
const origin = `https://preview-${'a'.repeat(32)}.freeappstore.online`;
const assets = resolve(process.env.PREVIEW_ASSETS || '../../sites/console/web/public');

async function prepare(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') console.log('Browser:', message.text());
  });
  await page.route(`${parent}/browser-preview-smoke`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Preview harness</title><main id="parent-only">Builder</main>',
    }),
  );
  if (process.env.PREVIEW_LIVE !== '1')
    await page.route(/^https:\/\/preview-[a-f0-9]{32}\.freeappstore\.online\//, async (route) => {
      const env = {
        DB: {
          prepare: () => ({
            bind: () => ({ first: async () => ({ r2_prefix: 'apps/console', release: null }) }),
          }),
        },
        APPS: {
          get: async (key: string) => {
            try {
              return {
                body: new Response(
                  await readFile(resolve(assets, key.slice('apps/console/'.length))),
                ).body,
              };
            } catch {
              return null;
            }
          },
        },
      } as unknown as Env;
      const result = await serveBrowserPreview(new Request(route.request().url()), env);
      await route.fulfill({
        status: result.status,
        headers: Object.fromEntries(result.headers),
        body: Buffer.from(await result.arrayBuffer()),
      });
    });
  // The real published SDK runs; account and telemetry traffic never reaches production.
  await page.route('https://api.freeappstore.online/**', (route) =>
    route.fulfill({
      status: route.request().url().includes('/auth/') ? 401 : 200,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Signed out preview fixture' }),
      headers: { 'Access-Control-Allow-Origin': origin },
    }),
  );
  await page.goto(`${parent}/browser-preview-smoke`);
  await page.evaluate(() => localStorage.setItem('fas:session', 'parent-credential-never-sent'));
  return errors;
}

test('built builder shows AI draft updates without a deployment', async ({ page }) => {
  test.skip(
    process.env.PREVIEW_LIVE !== '1' && !existsSync(resolve(assets, 'index.html')),
    'Requires the Actions-built console artifact.',
  );
  await prepare(page);
  if (process.env.PREVIEW_LIVE !== '1')
    await page.route(`${parent}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = path === '/' || !/\.[a-z0-9]+$/i.test(path) ? 'index.html' : path.slice(1);
      try {
        const body = await readFile(resolve(assets, file));
        const contentType = file.endsWith('.js')
          ? 'text/javascript'
          : file.endsWith('.css')
            ? 'text/css'
            : file.endsWith('.html')
              ? 'text/html'
              : 'application/octet-stream';
        await route.fulfill({ contentType, body });
      } catch {
        await route.fulfill({ status: 404, body: 'Missing artifact' });
      }
    });
  const user = {
    id: 'preview-fixture-owner',
    login: 'Preview fixture',
    avatarUrl: null,
    aud: 'console',
  };
  const project = {
    id: 'preview-fixture-session',
    name: 'Draft fixture',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deployed: false,
  };
  let files = substituteAppName(
    getTemplateFiles(APP_STARTER_CONFIG, 'generic', 'standalone'),
    'preview-fixture',
    'Preview Fixture',
  );
  let revision = 'a'.repeat(64);
  let active = false;
  let lastServedRevision = '';
  let holdNextRuntime = false;
  let runtimeHeld = false;
  let releaseRuntime!: () => void;
  const runtimeRelease = new Promise<void>((resolve) => {
    releaseRuntime = resolve;
  });
  await page.route(
    /^https:\/\/preview-[a-f0-9]{32}\.freeappstore\.online\/preview\/runtime\.js$/,
    async (route) => {
      if (holdNextRuntime) {
        holdNextRuntime = false;
        runtimeHeld = true;
        await runtimeRelease;
      }
      await route.fallback();
    },
  );
  const chats: string[] = [];
  const publishCalls: string[] = [];
  let historyMessages: unknown[] = [];
  let historyUnavailable = false;
  await page.route('https://api.freeappstore.online/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/publish') || path.includes('/deploys')) publishCalls.push(path);
    const body =
      path === '/v1/auth/me'
        ? user
        : path === '/v1/keys/status'
          ? { keys: [{ provider: 'anthropic', configured: true }] }
          : path === '/v1/agent/sessions'
            ? { sessions: [project] }
            : path.startsWith('/v1/agent/sessions/')
              ? { session: { ...project, messages: historyMessages } }
              : { apps: [], statuses: {}, ok: true };
    return route.fulfill({
      json: body,
      headers: {
        'Access-Control-Allow-Origin': parent,
        'Access-Control-Allow-Headers': 'Authorization,Content-Type',
        'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
      },
    });
  });
  await page.route('https://admin.freeappstore.online/**', (route) =>
    route.fulfill({ json: { statuses: {} }, headers: { 'Access-Control-Allow-Origin': parent } }),
  );
  await page.route('https://agent.freeappstore.online/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const headers = {
      'Access-Control-Allow-Origin': parent,
      'Access-Control-Allow-Headers': 'Authorization,Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    };
    if (path.endsWith('/chat') && route.request().method() === 'POST') {
      chats.push(route.request().postDataJSON().message);
      files = {
        ...files,
        'web/src/App.tsx': files['web/src/App.tsx']!.replace(
          'Welcome to Preview Fixture',
          'AI changed the draft',
        ),
      };
      revision = 'b'.repeat(64);
      active = true;
      const calls = [
        { id: 'write-main', name: 'write_file', input: { path: 'web/src/App.tsx' } },
        { id: 'write-failed', name: 'write_file', input: { path: 'web/src/Blocked.tsx' } },
      ];
      const results = [
        { id: 'write-main', isError: false },
        { id: 'write-failed', isError: true },
      ];
      historyMessages = [
        { role: 'user', content: 'Change the heading' },
        { role: 'assistant', content: 'Updated the draft.', toolCalls: calls },
        { role: 'tool_result', content: '', toolResults: results },
      ];
      const events = calls.flatMap((call, index) => [
        {
          type: 'tool_progress',
          data: JSON.stringify({ ...call, phase: 'preparing', turnId: 'fixture-turn' }),
        },
        {
          type: 'tool_call',
          data: JSON.stringify({ ...call, phase: 'running', turnId: 'fixture-turn' }),
        },
        {
          type: 'tool_result',
          data: JSON.stringify({
            id: call.id,
            tool: call.name,
            input: call.input,
            isError: results[index]!.isError,
            phase: results[index]!.isError ? 'failed' : 'completed',
            turnId: 'fixture-turn',
          }),
        },
      ]);
      events.push({ type: 'text', data: 'Updated the draft.' });
      return route.fulfill({
        contentType: 'text/event-stream',
        headers,
        body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
      });
    }
    if (path.endsWith('/history') && historyUnavailable)
      return route.fulfill({ status: 503, headers, json: { error: 'Fixture unavailable' } });
    if (path.endsWith('/workspace') && route.request().method() === 'GET')
      lastServedRevision = revision;
    const body = path.endsWith('/workspace')
      ? { files, revision, active, appId: null, appName: 'Preview Fixture' }
      : path.endsWith('/history')
        ? { messages: historyMessages, appId: null, deployStatus: null }
        : { state: 'idle', detail: 'Draft' };
    return route.fulfill({ json: body, headers });
  });
  await page.addInitScript(
    ({ user, project }) => {
      if (location.origin !== 'https://console.freeappstore.online') return;
      localStorage.setItem(
        'fas:session',
        JSON.stringify({ token: 'fixture-never-sent-to-preview', user }),
      );
      localStorage.setItem('fas_current_project', project.id);
      localStorage.setItem('fas_provider', 'anthropic');
    },
    { user, project },
  );
  await page.goto(`${parent}/`);
  await page.getByRole('button', { name: 'Draft fixture Draft', exact: true }).click();
  const frame = page.frameLocator('iframe[title="Draft preview"]');
  await expect(
    frame.getByRole('heading', { name: 'Welcome to Preview Fixture', exact: true }),
  ).toBeVisible({ timeout: 90_000 });
  holdNextRuntime = true;
  await page.getByPlaceholder('Build me a meditation timer...').fill('Change the heading');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  try {
    await expect.poll(() => runtimeHeld).toBe(true);
    const candidate = await page.locator('iframe[title="Preparing draft preview"]').elementHandle();
    await expect(
      frame.getByRole('heading', { name: 'Welcome to Preview Fixture', exact: true }),
    ).toBeVisible();
    // More writes arrive while compilation is deliberately slow. Keep the
    // current preview and candidate; compile only the newest queued source.
    files = {
      ...files,
      'web/src/App.tsx': files['web/src/App.tsx']!.replace(
        'AI changed the draft',
        'Latest queued draft',
      ),
    };
    revision = 'c'.repeat(64);
    active = false;
    await expect.poll(() => lastServedRevision).toBe(revision);
    expect(await candidate!.evaluate((element) => element.isConnected)).toBe(true);
    await expect(
      frame.getByRole('heading', { name: 'Welcome to Preview Fixture', exact: true }),
    ).toBeVisible();
  } finally {
    releaseRuntime();
  }
  await expect(
    frame.getByRole('heading', { name: 'Latest queued draft', exact: true }),
  ).toBeVisible({ timeout: 90_000 });
  expect(chats).toEqual(['Change the heading']);
  expect(publishCalls).toEqual([]);
  await expect(page.getByText('Wrote web/src/App.tsx', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Could not write web/src/Blocked.tsx', { exact: true })).toHaveCount(
    1,
  );
  await expect(page.getByRole('button', { name: 'Publish draft', exact: true })).toBeEnabled();
  await page.reload();
  await expect(page.getByText('Wrote web/src/App.tsx', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Could not write web/src/Blocked.tsx', { exact: true })).toHaveCount(
    1,
  );
  historyUnavailable = true;
  await page.reload();
  await expect(page.getByText('Wrote web/src/App.tsx', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Could not write web/src/Blocked.tsx', { exact: true })).toHaveCount(
    1,
  );
  await page.screenshot({ path: test.info().outputPath('builder-workspace.png'), fullPage: true });
});

async function preview(page: Page, files: Record<string, string>, revision: string) {
  await page.evaluate(
    ({ files, revision, origin }) => {
      const old = document.querySelector('iframe');
      old?.remove();
      const frame = document.createElement('iframe');
      frame.title = 'Draft preview';
      frame.sandbox.add('allow-scripts', 'allow-same-origin');
      frame.style.cssText = 'width:100%;height:850px;border:0';
      const events: Array<{ type: string; revision?: string; error?: string }> = [];
      Object.assign(window, { previewEvents: events });
      const listener = (event: MessageEvent) => {
        if (
          event.origin !== origin ||
          event.source !== frame.contentWindow ||
          event.data?.type !== 'fas-preview-ready'
        )
          return;
        window.removeEventListener('message', listener);
        const channel = new MessageChannel();
        channel.port1.onmessage = ({ data }) => {
          events.push(data);
          if (data.type === 'connected' && data.nonce === revision) {
            channel.port1.postMessage({ type: 'snapshot', revision, files });
          }
        };
        frame.contentWindow?.postMessage({ type: 'fas-preview-connect', nonce: revision }, origin, [
          channel.port2,
        ]);
      };
      window.addEventListener('message', listener);
      frame.src = origin;
      document.body.append(frame);
    },
    { files, revision, origin },
  );
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (window as unknown as { previewEvents: Array<{ type: string }> }).previewEvents.some(
            (event) => ['running', 'error'].includes(event.type),
          ),
        ),
      { timeout: 150_000 },
    )
    .toBe(true);
  const events = await page.evaluate(
    () =>
      (window as unknown as { previewEvents: Array<{ type: string; error?: string }> })
        .previewEvents,
  );
  console.log('Preview events:', JSON.stringify(events));
  return events;
}

for (const preset of ['standalone', 'connected'] as const) {
  test(`actual ${preset} starter, browser-only edit, persistence, error and repair`, async ({
    page,
  }) => {
    const errors = await prepare(page);
    const files = substituteAppName(
      getTemplateFiles(APP_STARTER_CONFIG, 'generic', preset),
      'preview-test',
      'Preview Test',
    );
    const initial = await preview(page, files, '1'.repeat(64));
    expect(initial.filter((event) => event.type === 'error')).toEqual([]);
    const frame = page.frameLocator('iframe');
    await expect(
      frame.getByRole('heading', { name: 'Welcome to Preview Test', exact: true }),
    ).toBeVisible();
    await expect(frame.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(frame.getByRole('navigation', { name: 'Main' })).toHaveCSS('display', 'flex');
    expect(await page.frames()[1].evaluate(() => localStorage.getItem('fas:session'))).toBeNull();
    expect(
      await page.frames()[1].evaluate(async () => {
        const request = indexedDB.open('preview-test-storage', 1);
        return new Promise<boolean>((resolve, reject) => {
          request.onsuccess = () => {
            request.result.close();
            resolve(true);
          };
          request.onerror = () => reject(request.error);
        });
      }),
    ).toBe(true);

    // Simulate the saved source update produced by the AI, retaining the SDK/Shell starter.
    files['web/src/App.tsx'] = files['web/src/App.tsx']!.replace(
      'function Home() {',
      `function Home() {\n  const [note, setNote] = useState(() => localStorage.getItem('preview-note') || '');\n  useEffect(() => localStorage.setItem('preview-note', note), [note]);`,
    )
      .replace('title={"Welcome to Preview Test"}', 'title={"Updated preview"}')
      .replace(
        'description="Edit web/src/App.tsx to get started." />;',
        'description="Edit web/src/App.tsx to get started." /><label>Preview note<input value={note} onChange={(event) => setNote(event.target.value)} /></label></>;',
      )
      .replace(
        'return <PageHeader title={"Updated preview"}',
        'return <><PageHeader title={"Updated preview"}',
      );
    const edited = await preview(page, files, '2'.repeat(64));
    expect(edited.filter((event) => event.type === 'error')).toEqual([]);
    await expect(
      frame.getByRole('heading', { name: 'Updated preview', exact: true }),
    ).toBeVisible();
    if (preset === 'standalone') {
      const input = frame.getByRole('textbox', { name: 'Preview note' });
      await input.pressSequentially('typing survives');
      await expect(input).toHaveValue('typing survives');
      expect(
        (await preview(page, files, '3'.repeat(64))).filter((event) => event.type === 'error'),
      ).toEqual([]);
      await expect(frame.getByRole('textbox', { name: 'Preview note' })).toHaveValue(
        'typing survives',
      );
    }
    const working = files['web/src/App.tsx']!;
    files['web/src/App.tsx'] =
      `${working}\nimport { x } from './missing-preview-file';\nconsole.log(x);`;
    const broken = await preview(page, files, '4'.repeat(64));
    expect(broken.some((event) => event.error?.includes('missing-preview-file'))).toBe(true);
    files['web/src/App.tsx'] = working;
    expect(
      (await preview(page, files, '5'.repeat(64))).filter((event) => event.type === 'error'),
    ).toEqual([]);
    await expect(
      frame.getByRole('heading', { name: 'Updated preview', exact: true }),
    ).toBeVisible();
    expect(await page.locator('#parent-only').textContent()).toBe('Builder');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      frame.getByRole('heading', { name: 'Updated preview', exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath(`${preset}-preview.png`),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
}

test('local SVG assets and stylesheets retain real browser URLs and CSS order', async ({
  page,
}) => {
  const errors = await prepare(page);
  const files = substituteAppName(
    getTemplateFiles(APP_STARTER_CONFIG, 'generic', 'standalone'),
    'preview-test',
    'Preview Test',
  );
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>';
  files['web/public/preview-mark.svg'] = svg;
  files['web/src/preview-check.svg'] = svg;
  files['web/src/preview-theme.css'] =
    '.asset-background { background-image: url("./preview-check.svg"); }';
  files['web/src/index.css'] =
    '@import "./preview-theme.css";\n' +
    files['web/src/index.css'] +
    '\n.asset-cascade { color: rgb(1, 2, 3); }';
  files['web/src/preview-last.css'] = '.asset-cascade { color: rgb(7, 8, 9); }';
  files['web/public/preview-extra.css'] = '.html-style { border-top: 7px solid rgb(10, 11, 12); }';
  files['web/index.html'] = files['web/index.html']!.replace(
    '</head>',
    '<link rel="stylesheet" href="/preview-extra.css"></head>',
  );
  files['web/src/main.tsx'] += '\nimport "./preview-last.css";';
  files['web/src/App.tsx'] = files['web/src/App.tsx']!.replace(
    'return <PageHeader title={"Welcome to Preview Test"} description="Edit web/src/App.tsx to get started." />;',
    'return <><PageHeader title={"Welcome to Preview Test"} /><img alt="Draft mark" src="/preview-mark.svg" /><div data-testid="asset-background" className="asset-background">Background</div><p data-testid="asset-cascade" className="asset-cascade html-style">Cascade</p></>;',
  );
  const events = await preview(page, files, '6'.repeat(64));
  expect(events.filter((event) => event.type === 'error')).toEqual([]);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('img', { name: 'Draft mark' })).toHaveAttribute('src', /^blob:/);
  await expect
    .poll(() =>
      frame
        .getByRole('img', { name: 'Draft mark' })
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(16);
  await expect(frame.getByTestId('asset-background')).toHaveCSS('background-image', /blob:/);
  await expect(frame.getByTestId('asset-cascade')).toHaveCSS('color', 'rgb(7, 8, 9)');
  await expect(frame.getByTestId('asset-cascade')).toHaveCSS('border-top-width', '7px');
  expect(errors).toEqual([]);
});

test('an early runtime error remains failed when module execution finishes', async ({ page }) => {
  await prepare(page);
  const files = substituteAppName(
    getTemplateFiles(APP_STARTER_CONFIG, 'generic', 'standalone'),
    'preview-test',
    'Preview Test',
  );
  files['web/src/main.tsx'] +=
    '\nwindow.dispatchEvent(new ErrorEvent("error", { message: "Early preview failure" }));';
  const events = await preview(page, files, '7'.repeat(64));
  expect(events.some((event) => event.error?.includes('Early preview failure'))).toBe(true);
  // Import completion used to send running after this error, clearing it in the UI.
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'Welcome to Preview Test', exact: true }),
  ).toBeVisible();
  const final = await page.evaluate(
    () => (window as unknown as { previewEvents: { type: string }[] }).previewEvents,
  );
  expect(final.some((event) => event.type === 'running')).toBe(false);
});

test('missing SDK export reports the package version and source file before module execution', async ({
  page,
}) => {
  await prepare(page);
  const files = substituteAppName(
    getTemplateFiles(APP_STARTER_CONFIG, 'generic', 'standalone'),
    'preview-test',
    'Preview Test',
  );
  const pkg = JSON.parse(files['web/package.json']!);
  pkg.dependencies['@freeappstore/sdk'] = '0.14.36';
  files['web/package.json'] = JSON.stringify(pkg);
  files['web/src/main.tsx'] +=
    '\nimport { getPreference } from "@freeappstore/sdk/persist"; console.log(getPreference);';
  const events = await preview(page, files, '8'.repeat(64));
  const failure = events.find((event) => event.type === 'error')?.error;
  expect(failure).toContain('@freeappstore/sdk/persist');
  expect(failure).toContain('@freeappstore/sdk@0.14.36');
  expect(failure).toContain('web/src/main.tsx');
  expect(failure).not.toContain('blob:');
});

test('dependency HTTP failures identify the imported entry and source rather than a blob', async ({
  page,
}) => {
  await prepare(page);
  await page.route(/^https:\/\/esm\.sh\/@freeappstore\/sdk@[^/]+\/ui\?/, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'text/plain',
      body: 'Dependency unavailable',
      headers: { 'Access-Control-Allow-Origin': '*' },
    }),
  );
  const files = substituteAppName(
    getTemplateFiles(APP_STARTER_CONFIG, 'generic', 'standalone'),
    'preview-test',
    'Preview Test',
  );
  const events = await preview(page, files, '9'.repeat(64));
  const failure = events.find((event) => event.type === 'error')?.error;
  expect(failure).toContain('@freeappstore/sdk/ui');
  expect(failure).toContain('HTTP 503');
  expect(failure).toContain('web/src/App.tsx');
  expect(failure).not.toContain('blob:');
});

test('nested dependency failures report the failing public URL and HTTP status', async ({
  page,
}) => {
  await prepare(page);
  await page.route(/^https:\/\/esm\.sh\/@freeappstore\/sdk@.*\/ui\.mjs(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'text/javascript',
      body: 'Missing dependency',
      headers: { 'Access-Control-Allow-Origin': '*', 'Timing-Allow-Origin': '*' },
    }),
  );
  const files = substituteAppName(
    getTemplateFiles(APP_STARTER_CONFIG, 'generic', 'standalone'),
    'preview-test',
    'Preview Test',
  );
  const events = await preview(page, files, 'a'.repeat(64));
  const failure = events.find((event) => event.type === 'error')?.error;
  expect(failure).toContain('https://esm.sh/');
  expect(failure).toContain('ui.mjs');
  expect(failure).toContain('HTTP 404');
  expect(failure).not.toContain('blob:');
});
