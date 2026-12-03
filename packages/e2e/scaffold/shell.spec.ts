import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const connected = process.env.SCAFFOLD_TEMPLATE === 'connected';
const appFile = resolve(process.env.SCAFFOLD_DIR!, 'web/src/App.tsx');

test('fresh scaffold resolves a published SDK with preference/auth lifecycle fixes (#340)', async () => {
  // Read the installed package, not the declared range: pnpm can retain an
  // older release in a template lockfile even when a fixed release is on npm.
  const { version } = JSON.parse(
    await readFile(
      resolve(process.env.SCAFFOLD_DIR!, 'web/node_modules/@freeappstore/sdk/package.json'),
      'utf8',
    ),
  );
  const [major, minor, patch] = version.split('.').map(Number);
  expect(
    major > 0 || minor > 16 || (minor === 16 && patch >= 12),
    `Installed SDK ${version} predates the shared-preference/auth lifecycle release; update the template lockfile`,
  ).toBe(true);
});

// The starter's defaults (#885, #896): apps are account-less (a settings icon,
// Settings without Account), and up to four icon + word nav items stay in the bar on
// phones. Most of this suite exercises Shell's account and phone-menu behaviour,
// which apps still get when they turn sign-in on or have more screens. Run it on
// that shape, and check the real starter defaults in their own tests below.
let starter = '';
async function served(marker: (source: string) => boolean) {
  await expect
    .poll(async () => marker(await (await fetch('http://127.0.0.1:5194/src/App.tsx')).text()))
    .toBe(true);
}
test.beforeAll(async () => {
  starter = await readFile(appFile, 'utf8');
  const accountShape = starter
    .replace('about={ABOUT}>', 'about={ABOUT} signIn>')
    .replace(/, icon: <Icon d="[^"]*" \/>/g, '');
  await writeFile(appFile, accountShape);
  await served((source) => source.includes('signIn: true') && !source.includes('icon: /'));
});
test.afterAll(async () => {
  if (starter) await writeFile(appFile, starter);
});

test.describe('starter defaults (#885)', () => {
  let accountShape = '';
  test.beforeEach(async () => {
    accountShape = await readFile(appFile, 'utf8');
    await writeFile(appFile, starter);
    await served((source) => source.includes('icon:'));
  });
  test.afterEach(async () => {
    await writeFile(appFile, accountShape);
  });

  test('topbar holds icon + word navigation; no status bar in a browser tab', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveCount(0);
    for (const label of ['Home', 'List', 'Stats']) {
      const link = nav.getByRole('link', { name: label, exact: true });
      await expect(link).toBeVisible();
      await expect(link.locator('svg')).toHaveCount(1);
    }
    await nav.getByRole('link', { name: 'Stats', exact: true }).click();
    await expect(page).toHaveURL(/\/stats$/);
    await expect(page.getByRole('heading', { name: 'Stats', exact: true })).toBeVisible();
    // Fixed px chrome: 44px targets + 2px padding + border (#908).
    expect((await page.locator('header').boundingBox())?.height).toBe(49);
    // A browser tab has its own bottom bars: the status bar shows only once installed (#904).
    await expect(page.locator('footer[data-fas-status-bar]')).toHaveCount(0);
  });

  test(`${connected ? 'connected apps get Settings → Account' : 'standalone apps get Settings without an account'}`, async ({
    page,
  }) => {
    await page.goto('/');
    const label = 'Settings';
    await page.locator(`header a[aria-label="${label}"]`).click();
    await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dark', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toHaveCount(
      connected ? 1 : 0,
    );
  });
});

async function openMenu(page: Page) {
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  if (await menu.isVisible()) await menu.click();
}

async function landmarks(page: Page) {
  for (const role of ['banner', 'navigation', 'main'] as const) {
    await expect(page.getByRole(role)).toBeVisible();
  }
}

test.beforeEach(async ({ page }) => {
  // Deterministic backend responses: exercise the real SDK and UI without OAuth
  // credentials, production data, or external service availability.
  await page.route('https://api.freeappstore.online/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/v1/analytics.js') {
      await route.fulfill({ contentType: 'application/javascript', body: '' });
    } else {
      await route.fulfill({ json: { value: null, friends: [], requests: [] } });
    }
  });
});

for (const theme of ['light', 'dark'] as const) {
  test(`compiled SDK floating surfaces and keyboard focus in ${theme} (#317)`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.addInitScript(() =>
      localStorage.setItem(
        'fas:session',
        JSON.stringify({
          token: 'browser-test-only',
          user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
        }),
      ),
    );
    await page.goto('/');
    await landmarks(page);
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      theme,
    );
    const skip = page.getByRole('link', { name: 'Skip to content' });
    expect((await skip.boundingBox())!.y).toBeLessThan(0);
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    await expect.poll(async () => (await skip.boundingBox())!.y).toBeGreaterThanOrEqual(0);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    if (testInfo.project.name === 'mobile') {
      await expect(menu).toBeVisible();
      await expect(page.locator('.fas-nav__list')).toBeHidden();
      await menu.click();
      const drawer = page.locator('.fas-nav__list');
      const bounds = (await drawer.boundingBox())!;
      expect(Math.round(bounds.x + bounds.width)).toBe(page.viewportSize()!.width);
      expect(bounds.height).toBeGreaterThan(page.viewportSize()!.height / 2);
      expect(
        await drawer.evaluate((el) => {
          const probe = document.createElement('div');
          probe.style.backgroundColor = 'var(--popover)';
          document.body.append(probe);
          const expected = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return getComputedStyle(el).backgroundColor === expected;
        }),
      ).toBe(true);
      await expect(page.getByRole('link', { name: 'Settings', exact: true }).last()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toBeFocused();
      await expect(drawer).toBeHidden();
    } else {
      await expect(menu).toBeHidden();
      await expect(page.locator('.fas-nav__list')).toHaveCSS('display', 'flex');
    }
    await page.getByRole('link', { name: 'Settings', exact: true }).last().click();
    const profile = page
      .getByRole('button', { name: 'Manage API Keys', exact: true })
      .locator('xpath=ancestor::div[contains(@class, "bg-panel")][1]');
    const opaque = async (locator: typeof profile) =>
      locator.evaluate((el) => {
        const context = document.createElement('canvas').getContext('2d')!;
        context.fillStyle = getComputedStyle(el).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[3];
      });
    expect(await opaque(profile)).toBe(255);
    await page.getByRole('button', { name: 'Manage Friends', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Friends' });
    await expect(dialog).toBeVisible();
    expect(await opaque(dialog)).toBe(255);
    await expect(dialog).toHaveCSS('border-style', 'solid');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`sdk-${theme}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(
      await page.locator('style#fas-nav-css, style#fas-shell-css, style#fas-ui-keyframes').count(),
    ).toBe(0);
  });

  test(`mobile menu is opaque over page text in ${theme} (#319)`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(() =>
      localStorage.setItem(
        'fas:session',
        JSON.stringify({
          token: 'browser-test-only',
          user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
        }),
      ),
    );
    await page.goto('/');
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('main')).not.toBeEmpty();
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      theme,
    );
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    const list = page.locator('.fas-nav__list');
    await expect(list).toBeVisible();
    // Canvas resolves the browser's computed CSS color, including its alpha.
    const alpha = await list.evaluate((element) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3] / 255;
    });
    expect(alpha).toBe(1);
  });
}

test('fresh scaffold: public screens, feature-level sign-in and Settings preferences', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await landmarks(page);
  await expect(page.getByRole('main').getByRole('heading', { name: /Welcome/ })).toBeVisible();
  if (connected) {
    await expect(
      page.getByText(
        'Sign in to load or save your private draft. Public parts of the app remain available.',
      ),
    ).toBeVisible();
  }
  // In a browser tab the standard Shell ends with no status bar and no store attribution (#904).
  await expect(page.getByRole('contentinfo')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Part of FreeAppStore' })).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await openMenu(page);
  await expect(
    page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  // About is never a screen or nav item: it lives at the bottom of Settings (#722).
  await expect(page.getByRole('navigation').getByRole('link', { name: 'About' })).toHaveCount(0);
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  if (await menu.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveCSS('outline-style', 'solid');
  }
  await page.locator('header a[aria-label="Settings"]').click();
  await expect(page).toHaveURL(/\/settings(?:\?|$)/);
  await expect(
    page.getByRole('main').getByRole('heading', { name: 'Settings', exact: true }),
  ).toBeFocused();
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  const listing = page.getByRole('main').getByRole('link', { name: /on FreeAppStore$/ });
  await expect(listing).toHaveAttribute(
    'href',
    /^https:\/\/freeappstore\.online\/apps\/[a-z0-9-]+$/,
  );
  await expect(listing).toHaveAttribute('target', '_blank');
  await expect(page.getByRole('main').getByText(/is a free app on FreeAppStore\./)).toBeVisible();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const originalSize = await page.locator('html').evaluate((el) => getComputedStyle(el).fontSize);
  await page.getByRole('button', { name: 'Large', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-text', 'lg');
  await expect
    .poll(() => page.locator('html').evaluate((el) => getComputedStyle(el).fontSize))
    .not.toBe(originalSize);
  await page.reload();
  await landmarks(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-text', 'lg');
  await expect(page.getByRole('button', { name: 'Large', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(errors).toEqual([]);
});

test('Shell resilience: render failure/retry, toast and browser offline events', async ({
  page,
  context,
  request,
}) => {
  // Add controls only to the disposable scaffold, inside its existing Shell.
  // Do not replace the Shell, SDK, navigation, or default screen under test.
  const original = await readFile(appFile, 'utf8');
  const instrumented =
    `import { useToast as useBrowserToast } from '@freeappstore/sdk/ui'\n${original}`.replace(
      /(<Shell\b[^>]*>)/,
      '$1<BrowserProbe />',
    ) +
    `
function BrowserProbe() {
  const toast = useBrowserToast()
  const [broken, setBroken] = useState(false)
  if (broken && sessionStorage.getItem('browser-crash') === 'yes') {
    throw new Error('Intentional browser resilience probe')
  }
  return <div>
    <button onClick={() => { sessionStorage.setItem('browser-crash', 'yes'); setBroken(true) }}>Break screen</button>
    <button onClick={() => toast.show('Browser toast', { duration: 0 })}>Show toast</button>
    <button onClick={() => toast.show('Timed toast', { duration: 500 })}>Timed toast</button>
  </div>
}
`;
  try {
    await writeFile(appFile, instrumented);
    // Wait for Vite to observe the temporary edit before loading its cached module.
    await expect
      .poll(async () =>
        (await (await request.get('/src/App.tsx')).text()).includes('function BrowserProbe'),
      )
      .toBe(true);
    if (connected)
      await page.addInitScript(() =>
        localStorage.setItem(
          'fas:session',
          JSON.stringify({
            token: 'browser-test-only',
            user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
          }),
        ),
      );
    await page.goto('/');
    await page.getByRole('button', { name: 'Break screen' }).click();
    await expect(page.getByRole('alert')).toContainText('Something went wrong');
    await landmarks(page);
    await page.evaluate(() => sessionStorage.removeItem('browser-crash'));
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show toast', exact: true }).click();
    await expect(page.locator('.fas-toast-region')).toHaveAttribute('aria-live', 'polite');
    await expect(page.locator('.fas-toast')).toHaveText('Browser toast×');
    await page.locator('.fas-toast').getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(page.locator('.fas-toast')).toHaveCount(0);
    await page.getByRole('button', { name: 'Timed toast', exact: true }).click();
    await expect(page.locator('.fas-toast')).toContainText('Timed toast');
    await expect(page.locator('.fas-toast')).toHaveCount(0);
    await context.setOffline(true);
    await expect(page.getByText(/You're offline/)).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss offline notice' }).click();
    await expect(page.getByText(/You're offline/)).toHaveCount(0);
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    // Wait for React to commit the dismissal-reset effect before going offline again
    await expect(page.getByText(/You're offline/)).toHaveCount(0);
    await context.setOffline(true);
    await expect(page.getByText(/You're offline/)).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByText(/You're offline/)).toHaveCount(0);
  } finally {
    await writeFile(appFile, original);
    await context.setOffline(false);
  }
});

for (const mode of ['ios', 'display-mode'] as const) {
  test(`installed app (${mode}) shows its name and address in the status bar, not store attribution`, async ({
    page,
  }) => {
    // Chromium cannot install a PWA in this context. Emulate the documented
    // installed-app signals, leaving the actual Shell and browser DOM intact.
    await page.addInitScript(
      ({ signedIn, mode }) => {
        localStorage.setItem('stores-text-size', 'xxl');
        if (mode === 'ios') Object.defineProperty(navigator, 'standalone', { value: true });
        else {
          const original = window.matchMedia.bind(window);
          window.matchMedia = (query) => {
            const result = original(query);
            if (query === '(display-mode: standalone)')
              Object.defineProperty(result, 'matches', { value: true });
            return result;
          };
        }
        if (signedIn)
          localStorage.setItem(
            'fas:session',
            JSON.stringify({
              token: 'browser-test-only',
              user: {
                id: 'gh:1',
                login: 'browser-test',
                avatarUrl: null,
                dateOfBirth: '2000-01-01',
              },
            }),
          );
      },
      { signedIn: connected, mode },
    );
    await page.goto('/');
    await landmarks(page);
    const bar = page.locator('footer[data-fas-status-bar]');
    // Fixed size: the Huge text size must not grow it, or the topbar (#908).
    expect((await bar.boundingBox())?.height).toBe(16);
    expect((await page.locator('header').boundingBox())?.height).toBe(49);
    await expect(bar.locator('span').first()).not.toHaveText('');
    await expect(page.locator('header')).not.toContainText(
      (await bar.locator('span').first().textContent()) ?? '',
    );
    const address = page.getByRole('contentinfo').getByRole('link');
    await expect(address).toHaveText(new URL(page.url()).host);
    await expect(address).toHaveAttribute('target', '_blank');
    // The app's store page, not its own address, which would stay in the installed app (#909).
    await expect(address).toHaveAttribute('href', /^https:\/\/freeappstore\.online\/apps\/[^/]+$/);
    await expect(page.getByRole('link', { name: 'Part of FreeAppStore' })).toHaveCount(0);
    // The status bar owns the bottom safe area: max(16px, safe area) tall, never the two added (#916).
    const frame = page.getByRole('contentinfo');
    await expect(frame).toHaveClass(/h-\[max\(16px,env\(safe-area-inset-bottom,0px\)\)\]/);
    // Check the compiled Tailwind rule so a missing utility cannot pass
    // merely because desktop safe-area insets default to zero.
    const height = await frame.evaluate((element) => {
      function findHeight(rules: CSSRuleList): string {
        for (const rule of rules) {
          if (
            rule instanceof CSSStyleRule &&
            element.matches(rule.selectorText) &&
            rule.style.height.includes('safe-area-inset-bottom')
          )
            return rule.style.height;
          if ('cssRules' in rule) {
            const nested = findHeight((rule as CSSGroupingRule).cssRules);
            if (nested) return nested;
          }
        }
        return '';
      }
      for (const sheet of document.styleSheets) {
        // External font stylesheets are not readable through CSSOM.
        if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
        const found = findHeight(sheet.cssRules);
        if (found) return found;
      }
      return '';
    });
    expect(height).toMatch(/^max\(16px, ?env\(safe-area-inset-bottom/);
  });
}

test('published SDK still supports an explicitly chosen Footer (#332)', async ({
  page,
  request,
}) => {
  const original = await readFile(appFile, 'utf8');
  try {
    await writeFile(
      appFile,
      `import { Footer as OptInFooter } from '@freeappstore/sdk/ui'\n${original}`.replace(
        /(<Shell\b[^>]*>)/,
        '$1<OptInFooter text="App-chosen attribution" />',
      ),
    );
    await expect
      .poll(async () =>
        (await (await request.get('/src/App.tsx')).text()).includes('App-chosen attribution'),
      )
      .toBe(true);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      localStorage.setItem(
        'fas:session',
        JSON.stringify({
          token: 'browser-test-only',
          user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
        }),
      );
    });
    await page.goto('/');
    await expect(page.locator('footer:not([data-fas-status-bar])')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'App-chosen attribution' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Part of FreeAppStore' })).toHaveCount(0);
  } finally {
    await writeFile(appFile, original);
  }
});

for (const provider of ['github', 'google']) {
  test(`avatar opens profile before choosing ${provider}`, async ({ page }, testInfo) => {
    const starts: string[] = [];
    page.on('request', (request) => {
      if (/\/v1\/auth\/[^/]+\/start/.test(request.url())) starts.push(request.url());
    });
    await page.goto('/');
    const avatar = page
      .locator('header > div')
      .last()
      .getByRole('link', { name: 'Settings', exact: true });
    await expect(page.locator('header').getByRole('button', { name: /Sign in/ })).toHaveCount(0);
    await avatar.click();
    await expect(page).toHaveURL(/\/settings(?:\?|$)/);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeFocused();
    expect(starts).toEqual([]);
    if (provider === 'github')
      await page.screenshot({
        path: testInfo.outputPath('profile-signed-out.png'),
        fullPage: true,
      });
    await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await avatar.click();
    const request = page.waitForRequest((req) => req.url().includes(`/v1/auth/${provider}/start`));
    await page
      .getByRole('button', { name: `Sign in with ${provider === 'github' ? 'GitHub' : 'Google'}` })
      .click();
    const url = new URL((await request).url());
    expect(new URL(url.searchParams.get('return_to')!).pathname).toBe('/settings');
  });
}

test('signed-in avatar opens account page and sign-out keeps profile available', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'fas:session',
      JSON.stringify({
        token: 'browser-test-only',
        user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
      }),
    ),
  );
  await page.goto('/');
  await page
    .locator('header > div')
    .last()
    .getByRole('link', { name: 'Settings', exact: true })
    .click();
  await expect(page).toHaveURL(/\/settings(?:\?|$)/);
  await expect(page.getByRole('main')).toContainText('browser-test');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/settings(?:\?|$)/);
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
});

test('profile returns to the originating URL after reload and OAuth preserves it (#338)', async ({
  page,
}) => {
  await page.goto('/?view=recent#entry');
  await page.locator('header').getByRole('link', { name: 'Settings', exact: true }).last().click();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Close settings' })).toHaveAttribute(
    'href',
    '/?view=recent#entry',
  );
  const request = page.waitForRequest((req) => req.url().includes('/v1/auth/github/start'));
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  const start = new URL((await request).url());
  const callback = new URL(start.searchParams.get('return_to')!);
  expect(callback.searchParams.get('returnTo')).toBe('/?view=recent#entry');
  await page.goto(callback.pathname + callback.search);
  await page.getByRole('link', { name: 'Close settings' }).click();
  await expect(page).toHaveURL(/\/\?view=recent#entry$/);
});
test('long account names fit narrow screens (#338)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'fas:session',
      JSON.stringify({
        token: 'browser-test-only',
        user: { id: 'gh:1', login: 'a'.repeat(200), avatarUrl: null, dateOfBirth: '2000-01-01' },
      }),
    ),
  );
  await page.goto('/settings');
  await expect(page.getByText('a'.repeat(200), { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('profile returns to the originating URL after reload and OAuth', async ({ page }) => {
  const origin = '/notes?sort=recent#saved';
  await page.goto(origin);
  await page
    .locator('header > div')
    .last()
    .getByRole('link', { name: 'Settings', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe(origin);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Close settings' })).toHaveAttribute('href', origin);
  await page.getByRole('link', { name: 'Close settings' }).click();
  await expect(page).toHaveURL(/\/notes\?sort=recent#saved$/);
  // Unknown paths show Home in the starter.
  await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
  await page
    .locator('header > div')
    .last()
    .getByRole('link', { name: 'Settings', exact: true })
    .click();
  const request = page.waitForRequest((req) => req.url().includes('/v1/auth/google/start'));
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  const oauth = new URL((await request).url());
  const callback = new URL(oauth.searchParams.get('return_to')!);
  expect(callback.searchParams.get('returnTo')).toBe(origin);
});

test('query and hash navigation keeps the current screen after Settings return (#387)', async ({
  page,
}) => {
  const original = await readFile(appFile, 'utf8');
  // The starter has one screen; add a second (#722 removed the About screen).
  const instrumented = original
    .replace(
      'const NAV: NavItem[] = [',
      'const NAV: NavItem[] = [{ label: "Notes", href: "/notes?sort=recent#saved", title: "Notes" }, ',
    )
    .replace('{ "/": Home, ', '{ "/": Home, "/notes": () => <PageHeader title="Notes" />, ');
  try {
    await writeFile(appFile, instrumented);
    await expect
      .poll(async () =>
        (await (await page.request.get('/src/App.tsx')).text()).includes('/notes?sort=recent'),
      )
      .toBe(true);
    await page.goto('/');
    await openMenu(page);
    await page.getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\?sort=recent#saved$/);
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
    await page.locator('header a[aria-label="Settings"]').click();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    const close = page.getByRole('link', { name: 'Close settings', exact: true });
    await expect(close).toHaveAttribute('href', '/notes?sort=recent#saved');
    await expect(close.locator('svg')).toHaveAttribute('width', '24');
    await expect(close.locator('svg')).toHaveAttribute('height', '24');
    await expect(page.getByRole('link', { name: 'Back to app' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Close settings' })).toHaveAttribute(
      'href',
      '/notes?sort=recent#saved',
    );
    await page.reload();
    await page.getByRole('link', { name: 'Close settings' }).click();
    await expect(page).toHaveURL(/\/notes\?sort=recent#saved$/);
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  } finally {
    await writeFile(appFile, original);
  }
});

test('profile contains long names and keyboard navigation closes the drawer', async ({ page }) => {
  const login = 'a'.repeat(39);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.addInitScript(
    (login) =>
      localStorage.setItem(
        'fas:session',
        JSON.stringify({
          token: 'browser-test-only',
          user: { id: 'gh:1', login, avatarUrl: null, dateOfBirth: '2000-01-01' },
        }),
      ),
    login,
  );
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  await menu.click();
  const avatar = page
    .locator('header > div')
    .last()
    .getByRole('link', { name: 'Settings', exact: true });
  await avatar.focus();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeFocused();
  const name = page.getByText(login, { exact: true });
  await expect(name).toBeVisible();
  const right = await name.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return Math.max(...Array.from(range.getClientRects()).map((rect) => rect.right));
  });
  expect(right).toBeLessThanOrEqual(320);
});

test('profile without a router preserves native navigation and browser scroll ownership', async ({
  page,
}) => {
  const original = await readFile(appFile, 'utf8');
  await page.addInitScript(() =>
    localStorage.setItem(
      'fas:session',
      JSON.stringify({
        token: 'browser-test-only',
        user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
      }),
    ),
  );
  try {
    await writeFile(appFile, original.replace('onNavigate={navigate}', ''));
    // Wait for the edited module before loading the page. Reloading a stale
    // router module can retain its manual scroll mode in the history entry.
    await expect
      .poll(async () => (await page.request.get('/src/App.tsx')).text())
      .not.toMatch(/onNavigate:\s*navigate/);
    await page.goto('/');
    await expect(page.locator('header')).toBeVisible();
    expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto');
    await page.evaluate(() => {
      document.documentElement.dataset.nativeProbe = 'before';
    });
    await page
      .locator('header > div')
      .last()
      .getByRole('link', { name: 'Settings', exact: true })
      .click();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.nativeProbe)).toBeUndefined();
    expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto');
    await page.goBack();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto');
  } finally {
    await writeFile(appFile, original);
  }
});

test('query/hash navigation preserves profile return destination (#339)', async ({
  page,
  request,
}) => {
  const original = await readFile(appFile, 'utf8');
  const instrumented = original.replace(
    'const NAV: NavItem[] = [',
    "const NAV: NavItem[] = [{ label: 'Filtered', href: '/?filter=new#results', title: 'Filtered' },",
  );
  try {
    await writeFile(appFile, instrumented);
    await expect
      .poll(async () => (await (await request.get('/src/App.tsx')).text()).includes('Filtered'))
      .toBe(true);
    if (connected)
      await page.addInitScript(() =>
        localStorage.setItem(
          'fas:session',
          JSON.stringify({
            token: 'browser-test-only',
            user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
          }),
        ),
      );
    await page.goto('/');
    await openMenu(page);
    await page.getByRole('link', { name: 'Filtered', exact: true }).click();
    await expect(page).toHaveURL(/\?filter=new#results$/);
    const profile = page.locator('header a[aria-label="Settings"]');
    await expect(profile).toHaveAttribute(
      'href',
      '/settings?returnTo=%2F%3Ffilter%3Dnew%23results',
    );
    await profile.click();
    await page.reload();
    await page.getByRole('link', { name: 'Close settings', exact: true }).click();
    await expect(page).toHaveURL(/\?filter=new#results$/);
    await expect(page).toHaveTitle('Filtered');
    await landmarks(page);
  } finally {
    await writeFile(appFile, original);
  }
});

test('hash navigation keeps its anchor and updates the avatar return URL (#339)', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'fas:session',
      JSON.stringify({
        token: 'browser-test-only',
        user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
      }),
    ),
  );
  await page.goto('/');
  await expect(page.locator('header')).toBeVisible();
  await page.evaluate(() => {
    const main = document.querySelector('main')!;
    const link = document.createElement('a');
    link.href = '#sweep-details';
    link.textContent = 'Jump to sweep details';
    const spacer = document.createElement('div');
    spacer.style.height = '1200px';
    const target = document.createElement('h2');
    target.id = 'sweep-details';
    target.tabIndex = -1;
    target.textContent = 'Sweep details';
    main.append(link, spacer, target);
  });
  await page.getByRole('link', { name: 'Jump to sweep details' }).click();
  const target = page.getByRole('heading', { name: 'Sweep details' });
  await expect(target).toBeInViewport();
  await expect(target).toBeFocused();
  await expect(
    page.locator('header').getByRole('link', { name: 'Settings', exact: true }).last(),
  ).toHaveAttribute('href', '/settings?returnTo=%2F%23sweep-details');
});

test('query-only history changes refresh the profile return link (#339)', async ({ page }) => {
  await page.goto('/settings?returnTo=%2Fabout');
  await expect(page.getByRole('link', { name: 'Close settings' })).toHaveAttribute(
    'href',
    '/about',
  );
  // Seed another same-document entry, as an app-owned router can do.
  await page.evaluate(() => {
    history.pushState(null, '', '/settings?returnTo=%2Fnotes');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('link', { name: 'Close settings' })).toHaveAttribute(
    'href',
    '/notes',
  );
  await page.goBack();
  await expect(page.getByRole('link', { name: 'Close settings' })).toHaveAttribute(
    'href',
    '/about',
  );
});

for (const blocked of [false, true]) {
  test(`profile and topbar share preferences with storage ${blocked ? 'blocked' : 'available'} (#340)`, async ({
    page,
  }) => {
    await page.addInitScript((blocked) => {
      localStorage.setItem(
        'fas:session',
        JSON.stringify({
          token: 'browser-test-only',
          user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
        }),
      );
      if (blocked) {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith('stores-')) throw new DOMException('Blocked', 'SecurityError');
          setItem.call(this, key, value);
        };
      }
    }, blocked);
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Large', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Large', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('html')).toHaveAttribute('data-text', 'lg');
    await page.getByRole('button', { name: 'Small', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Small', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('html')).toHaveAttribute('data-text', 'sm');
    await page.getByRole('link', { name: 'Close settings', exact: true }).click();
    await page.locator('header a[aria-label="Settings"]').click();
    await expect(page.getByRole('button', { name: 'Small', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    if (!blocked) {
      await page.reload();
      await expect(page.getByRole('button', { name: 'Small', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
  });
}

test('preference changes synchronize across tabs (#340)', async ({ page, context }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'fas:session',
      JSON.stringify({
        token: 'browser-test-only',
        user: { id: 'gh:1', login: 'browser-test', avatarUrl: null, dateOfBirth: '2000-01-01' },
      }),
    ),
  );
  await page.goto('/settings');
  const other = await context.newPage();
  try {
    await other.route('https://api.freeappstore.online/**', (route) =>
      new URL(route.request().url()).pathname === '/v1/analytics.js'
        ? route.fulfill({ contentType: 'application/javascript', body: '' })
        : route.fulfill({ json: { value: null, friends: [], requests: [] } }),
    );
    await other.goto('/settings');
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(other.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await other.getByRole('button', { name: 'Large', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Large', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('html')).toHaveAttribute('data-text', 'lg');
  } finally {
    await other.close();
  }
});

test('development mode does not request the absent production service worker', async ({ page }) => {
  const requests: string[] = [];
  const errors: string[] = [];
  // Failed worker script fetches need not appear in page request events.
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/sw.js') requests.push(request.url());
  });
  await page.goto('/');
  await expect(page.getByRole('main')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
  expect(
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
  ).toBe(0);
});
