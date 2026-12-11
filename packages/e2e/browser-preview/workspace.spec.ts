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
      const file = path === '/' ? 'index.html' : path.slice(1);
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
  const chats: string[] = [];
  const publishCalls: string[] = [];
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
              ? { session: { ...project, messages: [] } }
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
      return route.fulfill({
        contentType: 'text/event-stream',
        headers,
        body: `data: ${JSON.stringify({ type: 'text', data: 'Updated the draft.' })}\n\n`,
      });
    }
    const body = path.endsWith('/workspace')
      ? { files, revision, appId: null, appName: 'Preview Fixture' }
      : path.endsWith('/history')
        ? { messages: [], appId: null, deployStatus: null }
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
  await page.evaluate((id) => {
    history.pushState(null, '', `/build/app/${id}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, project.id);
  const frame = page.frameLocator('iframe[title="Draft preview"]');
  await expect(
    frame.getByRole('heading', { name: 'Welcome to Preview Fixture', exact: true }),
  ).toBeVisible({ timeout: 90_000 });
  await page.getByPlaceholder('Build me a meditation timer...').fill('Change the heading');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    frame.getByRole('heading', { name: 'AI changed the draft', exact: true }),
  ).toBeVisible({ timeout: 90_000 });
  expect(chats).toEqual(['Change the heading']);
  expect(publishCalls).toEqual([]);
  await expect(page.getByRole('button', { name: 'Publish draft', exact: true })).toBeEnabled();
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
