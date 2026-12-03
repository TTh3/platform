import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractInlineManifest } from '@freeappstore/compliance';
import {
  checkMobileLayout,
  checkUiRules,
  compareBarHeights,
  computeQualityIndex,
  type MobileLayoutWarning,
  REFERENCE_VIEWPORTS,
  UI_FAIL_RULES,
  UI_RULE_TEXT_SIZES,
  UI_RULE_VIEWPORTS,
  type UiRuleViewport,
  type UiRuleWarning,
  viewportKey,
} from '@freeappstore/quality';
import { Command } from 'commander';

/**
 * Runtime viewport check: builds the app, serves the dist statically,
 * launches a headless browser at the manifest's declared
 * `min_viewport_width` in both portrait and landscape, and measures
 * whether `scrollWidth/Height` exceeds `clientWidth/Height`. Returns
 * non-zero if the app actually scrolls at the size it claims to support.
 *
 * Why a separate command (not folded into `fas check`):
 * - Playwright + Chromium download is ~300 MB; making it a peer dep
 *   keeps the main CLI install light.
 * - A real browser run takes seconds, not the ms `fas check` aims for.
 * - Most creators run `fas check` constantly during dev; runtime
 *   checks are a pre-publish step.
 */

interface ScreenCheckOptions {
  dir: string;
  port: number;
  /** Skip `pnpm build` — assume dist/ is already current. */
  skipBuild: boolean;
  /** Save a PNG of every viewport to ./screencheck-out/. */
  screenshots: boolean;
  /**
   * Hit a target URL or live deployment instead of the local dist.
   * Useful for checking what visitors actually see in production.
   */
  url: string | null;
}

interface ClippingElement {
  tag: string;
  cls: string;
  id: string | null;
  scrollW: number;
  scrollH: number;
  clientW: number;
  clientH: number;
  clipsX: boolean;
  clipsY: boolean;
}

interface ViewportTest {
  label: string;
  width: number;
  height: number;
}

interface MeasureResult {
  label: string;
  width: number;
  height: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollsX: boolean;
  /**
   * Inner-clipping elements: any element with overflow:hidden|clip
   * whose content overflows. Document scroll = false but pixels are
   * still being cut off (e.g., a sidebar / control panel half off-screen
   * inside a `100vw` flex container).
   */
  clippingElements: ClippingElement[];
  /** Mobile-first layout warnings (#902); checked at portrait phone sizes only. */
  mobileWarnings: MobileLayoutWarning[];
}

const DEFAULT_PORT = 4571;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export const screencheckCommand = new Command('screencheck')
  .description(
    'Run a real browser at the manifest-declared viewport in portrait + landscape and verify the app never scrolls sideways or clips content (scrolling down is fine).',
  )
  .option('--dir <path>', 'Repo dir to check (defaults to cwd).', process.cwd())
  .option('--port <n>', `Static-server port (default ${DEFAULT_PORT}).`, String(DEFAULT_PORT))
  .option('--skip-build', 'Skip `pnpm build` — assume web/dist is current.', false)
  .option(
    '--screenshots',
    'Save a PNG per viewport to ./screencheck-out/ for visual review.',
    false,
  )
  .option('--url <url>', 'Check a live URL instead of the local build.')
  .action(
    async (raw: {
      dir: string;
      port: string;
      skipBuild?: boolean;
      screenshots?: boolean;
      url?: string;
    }) => {
      const opts: ScreenCheckOptions = {
        dir: raw.dir,
        port: Number(raw.port),
        skipBuild: Boolean(raw.skipBuild),
        screenshots: Boolean(raw.screenshots),
        url: raw.url ?? null,
      };

      const playwright = await loadPlaywright(opts.dir);
      if (!playwright) {
        process.stdout.write(
          '\n⚠  Playwright not installed.\n' +
            '   Run: pnpm add -D playwright && npx playwright install chromium\n' +
            '   Then re-run: fas screencheck\n',
        );
        process.exit(1);
      }

      // For --url, skip the manifest read and use safe defaults.
      let minWidth: number;
      let orientation: string;
      let appName: string | undefined;
      if (opts.url) {
        minWidth = 320;
        orientation = 'any';
        process.stdout.write(`\nChecking ${opts.url} (live URL — manifest not consulted).\n`);
      } else {
        const manifest = await readManifest(opts.dir);
        if (!manifest) {
          process.stdout.write(
            '\n✗ No manifest found: neither web/public/manifest.json nor an inline VitePWA manifest in web/vite.config.ts.\n',
          );
          process.exit(1);
        }
        minWidth =
          typeof manifest.min_viewport_width === 'number' ? manifest.min_viewport_width : 320;
        orientation = typeof manifest.orientation === 'string' ? manifest.orientation : 'any';
        const name = manifest.short_name ?? manifest.name;
        appName = typeof name === 'string' ? name : undefined;
        process.stdout.write(`\nManifest: orientation=${orientation} · min ${minWidth}px wide\n`);
      }

      const matrix = pickMatrix(minWidth, orientation);
      if (matrix.length === 0) {
        process.stdout.write('\n✗ Manifest orientation is invalid or no test sizes apply.\n');
        process.exit(1);
      }
      process.stdout.write(
        `Testing ${matrix.length} reference viewports across the device matrix.\n`,
      );

      let url: string;
      let server: { close: () => void } | null = null;
      if (opts.url) {
        url = opts.url;
      } else {
        if (!opts.skipBuild) {
          process.stdout.write('\nBuilding web/dist…\n');
          await runShell('pnpm', ['build'], opts.dir);
        }
        const distDir = resolve(opts.dir, 'web', 'dist');
        if (!existsSync(distDir)) {
          process.stdout.write(`\n✗ ${distDir} doesn't exist. Run \`pnpm build\` first.\n`);
          process.exit(1);
        }
        server = await startServer(distDir, opts.port);
        url = `http://localhost:${opts.port}/`;
        process.stdout.write(`Serving ${distDir} at ${url}\n\n`);
      }

      const shotsDir = resolve(opts.dir, 'screencheck-out');
      if (opts.screenshots) {
        const { mkdirSync } = await import('node:fs');
        mkdirSync(shotsDir, { recursive: true });
        process.stdout.write(`Saving screenshots to ${shotsDir}\n\n`);
      }

      let exitCode = 0;
      try {
        const browser = await playwright.launch();
        const results: MeasureResult[] = [];
        const passing = new Set<string>();
        for (const t of matrix) {
          const r = await measure(browser, url, t, opts.screenshots ? shotsDir : null, appName);
          results.push(r);
          renderResult(r);
          if (fits(r)) {
            passing.add(t.label);
          }
        }
        renderMobileWarnings(results);
        const uiResults = await measureUiRules(browser, url);
        const uiFailures = uiRuleFailures(uiResults);
        renderUiRuleWarnings(uiResults);
        await browser.close();
        if (uiFailures.length > 0) exitCode = 1;

        const cov = computeCoverage(matrix, passing);
        const failed = results.filter((r) => !fits(r)).length;
        process.stdout.write('\n');
        renderCoverage(cov, matrix);
        process.stdout.write('\n');
        if (failed > 0) {
          process.stdout.write(
            `✗ ${failed}/${results.length} reference viewports have layout issues.\n`,
          );
          const blocking = blockingFailures(matrix, passing, minWidth);
          if (blocking.length > 0) {
            process.stdout.write(
              `  ${blocking.length} failing viewport(s) are within your declared range (${minWidth}px and up): ${blocking.map((t) => t.label).join('; ')}.\n`,
            );
            process.stdout.write(
              '  Either fix the layout or raise min_viewport_width in your manifest.\n',
            );
            exitCode = 1;
          } else {
            process.stdout.write(
              `  The failures are below your declared min (${minWidth}px) or at desktop widths, so they don't fail the run.\n`,
            );
          }
        } else {
          process.stdout.write(`✓ All ${results.length} reference viewports fit cleanly.\n`);
          const minPassing = Math.min(
            ...matrix.filter((t) => passing.has(t.label)).map((t) => t.width),
          );
          if (minPassing < minWidth) {
            process.stdout.write(
              `  You could lower min_viewport_width to ${minPassing} — your app actually fits there.\n`,
            );
          }
        }
      } finally {
        server?.close();
      }
      process.exit(exitCode);
    },
  );

interface ViewportTestExpanded extends ViewportTest {
  share: number;
  orientation: 'portrait' | 'landscape';
}

// The device matrix and coverage math come from @freeappstore/quality, the
// same source as the /quality dashboard and the storefront badge, so the CLI
// and the dashboard report the same numbers (#281).
export function pickMatrix(_minWidth: number, orientation: string): ViewportTestExpanded[] {
  const isPortrait = orientation === 'portrait' || orientation === 'portrait-primary';
  const isLandscape = orientation === 'landscape' || orientation === 'landscape-primary';
  const isAny = orientation === 'any' || orientation === 'unspecified' || !orientation;
  return REFERENCE_VIEWPORTS.filter(
    (r) =>
      ((isPortrait || isAny) && r.orientation === 'portrait') ||
      ((isLandscape || isAny) && r.orientation === 'landscape'),
  ).map((r) => ({
    label: `${r.orientation} ${r.width}×${r.height} (${r.label})`,
    width: r.width,
    height: r.height,
    share: r.share,
    orientation: r.orientation,
  }));
}

/**
 * Device coverage for a pass/fail result: quality's computeQualityIndex, which
 * sums the device share of each passing width bucket (so a layout that breaks
 * in the middle of the range isn't scored by its narrowest passing width).
 */
export function computeCoverage(
  matrix: ViewportTestExpanded[],
  passing: Set<string>,
): { portrait: number; landscape: number; overall: number; brokenSizes: ViewportTestExpanded[] } {
  const passingKeys = new Set(matrix.filter((t) => passing.has(t.label)).map(viewportKey));
  const index = computeQualityIndex(matrix, passingKeys);
  return { ...index, brokenSizes: matrix.filter((t) => !passing.has(t.label)) };
}

/** Phones and tablets: failures above this width are reported but don't fail the run. */
const DESKTOP_WIDTH = 1024;

/**
 * Viewports whose failure fails the run: every tested width from the
 * declared min_viewport_width up to tablet size. Desktop-class widths only
 * fail it when the declared minimum is itself that wide. The old rule only
 * counted a width exactly equal to the minimum, so a 375px minimum (no such
 * test width) never failed, even when every viewport did (#281).
 */
export function blockingFailures(
  matrix: ViewportTestExpanded[],
  passing: Set<string>,
  minWidth: number,
): ViewportTestExpanded[] {
  const declared = matrix.filter((t) => t.width >= minWidth);
  const handheld = declared.filter((t) => t.width < DESKTOP_WIDTH);
  return (handheld.length ? handheld : declared).filter((t) => !passing.has(t.label));
}

async function measure(
  browser: { newPage: (opts: unknown) => Promise<unknown> },
  url: string,
  t: ViewportTest,
  shotsDir: string | null,
  appName: string | undefined,
): Promise<MeasureResult> {
  // Cast through unknown — we only call a tiny subset of the Page API
  // and don't want to take a Playwright type dep at module load time.
  const page = (await browser.newPage({ viewport: { width: t.width, height: t.height } })) as {
    goto: (u: string, o?: unknown) => Promise<unknown>;
    waitForLoadState: (state: string, o?: unknown) => Promise<unknown>;
    evaluate: <T, A = undefined>(fn: (arg: A) => T, arg?: A) => Promise<T>;
    screenshot: (opts: { path: string; fullPage?: boolean }) => Promise<unknown>;
    close: () => Promise<void>;
  };
  await gotoSettled(page, url);
  // Small settle delay — fonts, images, late-load JS.
  await page.evaluate(() => new Promise<void>((r) => setTimeout(r, 250)));
  // Bundle the document-level metrics + inner-clipping scan into one
  // page.evaluate, written as a string so TS doesn't try to type-check
  // browser globals like `document` and `getComputedStyle`. This catches
  // the common case where a layout uses `overflow:hidden` on a parent
  // to mask an oversized child — visually content is cropped, but the
  // document doesn't scroll, so a naive scrollWidth check passes.
  const dim = await page.evaluate(
    new Function(`
      const root = document.documentElement;
      const TOL = 1;
      const clipping = [];
      const elements = document.querySelectorAll('*');
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        const cs = getComputedStyle(el);
        // Visually hidden text (sr-only) and ellipsis truncation clip on purpose (#921).
        const box = el.getBoundingClientRect();
        if ((box.width <= 1 && box.height <= 1) || cs.textOverflow === 'ellipsis') continue;
        const ovx = cs.overflowX;
        const ovy = cs.overflowY;
        const xClipped = (ovx === 'hidden' || ovx === 'clip') && el.scrollWidth > el.clientWidth + TOL;
        const yClipped = (ovy === 'hidden' || ovy === 'clip') && el.scrollHeight > el.clientHeight + TOL;
        if (xClipped || yClipped) {
          clipping.push({
            tag: el.tagName.toLowerCase(),
            cls: (el.className || '').toString().slice(0, 50),
            id: el.id || null,
            scrollW: el.scrollWidth,
            scrollH: el.scrollHeight,
            clientW: el.clientWidth,
            clientH: el.clientHeight,
            clipsX: xClipped,
            clipsY: yClipped,
          });
        }
      }
      return {
        scrollWidth: root.scrollWidth,
        scrollHeight: root.scrollHeight,
        clientWidth: root.clientWidth,
        clientHeight: root.clientHeight,
        clipping: clipping,
      };
    `) as () => {
      scrollWidth: number;
      scrollHeight: number;
      clientWidth: number;
      clientHeight: number;
      clipping: ClippingElement[];
    },
  );

  const mobileWarnings = isPhonePortrait(t)
    ? await page.evaluate(checkMobileLayout, appName ? { appName } : {})
    : [];

  if (shotsDir) {
    const safe = t.label.replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
    await page.screenshot({ path: join(shotsDir, `${safe}.png`) });
  }
  await page.close();
  // Use a 1px tolerance — sub-pixel rounding and CSS-zoom quirks can
  // make scrollWidth = clientWidth + 1 even when nothing visibly
  // overflows.
  const TOLERANCE = 1;
  return {
    label: t.label,
    width: t.width,
    height: t.height,
    scrollWidth: dim.scrollWidth,
    scrollHeight: dim.scrollHeight,
    scrollsX: dim.scrollWidth > dim.clientWidth + TOLERANCE,
    clippingElements: dim.clipping,
    mobileWarnings,
  };
}

/**
 * An app fits a viewport when it never scrolls sideways and nothing is clipped. Scrolling down
 * is normal for an app (docs/ui-rules.md rule 3); the no-vertical-scroll rule is for games (#921).
 */
export function fits(r: Pick<MeasureResult, 'scrollsX' | 'clippingElements'>): boolean {
  return !r.scrollsX && r.clippingElements.length === 0;
}

/** Portrait phones, where the one-top-bar rule applies. */
export function isPhonePortrait(t: { width: number; height: number }): boolean {
  return t.width < 600 && t.height > t.width;
}

/**
 * Mobile-first layout warnings (#902), once per finding with the sizes it was
 * seen at. Warnings never change the exit code.
 */
export function mobileWarningLines(
  results: ReadonlyArray<{ width: number; mobileWarnings: MobileLayoutWarning[] }>,
): string[] {
  const seen = new Map<string, { w: MobileLayoutWarning; sizes: number[] }>();
  for (const r of results) {
    for (const w of r.mobileWarnings) {
      const key = `${w.rule} ${w.selector} ${w.message}`;
      const entry = seen.get(key) ?? { w, sizes: [] };
      entry.sizes.push(r.width);
      seen.set(key, entry);
    }
  }
  return [...seen.values()].map(
    ({ w, sizes }) => `<${w.selector}> ${w.message} (at ${sizes.join(', ')}px wide)`,
  );
}

function renderMobileWarnings(results: MeasureResult[]): void {
  const lines = mobileWarningLines(results);
  if (lines.length === 0) return;
  const isTTY = Boolean(process.stdout.isTTY) && process.env.NO_COLOR !== '1';
  const warn = (s: string) => (isTTY ? `\x1b[33m${s}\x1b[39m` : s);
  process.stdout.write(
    `\n${warn('⚠')} Mobile layout (warnings, see https://docs.freeappstore.online/ui/#phones-top-bar-bottom-tabs-content-first):\n`,
  );
  for (const line of lines) process.stdout.write(`  ${warn('⚠')} ${line}\n`);
}

/**
 * Loads a page and waits for it to settle without requiring the network to go
 * idle: apps that keep fetching (manifests, precache, long-lived requests)
 * never reach `networkidle`, so that wait is capped and its timeout ignored.
 */
export async function gotoSettled(
  page: {
    goto: (u: string, o?: unknown) => Promise<unknown>;
    waitForLoadState: (state: string, o?: unknown) => Promise<unknown>;
  },
  url: string,
  idleMs = 3000,
): Promise<void> {
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: idleMs }).catch(() => undefined);
}

/** One UI-rules finding with the sizes it was seen at. */
export interface UiRuleResult {
  /** e.g. `phone 390×844, Huge text`. */
  viewport: string;
  warnings: UiRuleWarning[];
}

/** Viewport label for the UI-rules pass: `phone 390×844, Huge text`. */
export function uiRuleViewportLabel(v: UiRuleViewport, textLabel: string): string {
  return `${v.label} ${v.width}×${v.height}, ${textLabel}`;
}

/** The UI-rules findings that fail the run (#925): objective rules only. */
export function uiRuleFailures(results: readonly UiRuleResult[]): UiRuleResult[] {
  return results
    .map((r) => ({ ...r, warnings: r.warnings.filter((w) => UI_FAIL_RULES.includes(w.rule)) }))
    .filter((r) => r.warnings.length > 0);
}

/**
 * UI-rules findings (#919), once per rule and selector with every viewport it
 * was seen at.
 */
export function uiRuleLines(results: readonly UiRuleResult[]): string[] {
  const seen = new Map<string, { w: UiRuleWarning; viewports: string[] }>();
  for (const r of results) {
    for (const w of r.warnings) {
      const key = `${w.rule} ${w.selector}`;
      const entry = seen.get(key) ?? { w, viewports: [] };
      entry.viewports.push(r.viewport);
      seen.set(key, entry);
    }
  }
  return [...seen.values()].map(
    ({ w, viewports }) => `[${w.rule}] <${w.selector}> ${w.message} (at ${viewports.join('; ')})`,
  );
}

function renderUiRuleWarnings(results: UiRuleResult[]): void {
  const failures = uiRuleLines(uiRuleFailures(results));
  const warnings = uiRuleLines(
    results.map((r) => ({
      ...r,
      warnings: r.warnings.filter((w) => !UI_FAIL_RULES.includes(w.rule)),
    })),
  );
  const isTTY = Boolean(process.stdout.isTTY) && process.env.NO_COLOR !== '1';
  const warn = (s: string) => (isTTY ? `\x1b[33m${s}\x1b[39m` : s);
  const bad = (s: string) => (isTTY ? `\x1b[31m${s}\x1b[39m` : s);
  if (failures.length === 0 && warnings.length === 0) {
    process.stdout.write(
      `\n✓ UI rules: no findings at ${results.length} viewport/text-size combinations.\n`,
    );
    return;
  }
  if (failures.length > 0) {
    process.stdout.write(
      `\n${bad('✗')} UI rules that fail the run (see https://docs.freeappstore.online/ui-rules/):\n`,
    );
    for (const line of failures) process.stdout.write(`  ${bad('✗')} ${line}\n`);
  }
  if (warnings.length > 0) {
    process.stdout.write(
      `\n${warn('⚠')} UI rules (warnings, see https://docs.freeappstore.online/ui-rules/):\n`,
    );
    for (const line of warnings) process.stdout.write(`  ${warn('⚠')} ${line}\n`);
  }
}

/**
 * Emulates an installed app: the SDK's useStandalone reads this media query
 * and navigator.standalone, so the status bar renders.
 */
const STANDALONE_SCRIPT = `
  (() => {
    const orig = window.matchMedia.bind(window);
    window.matchMedia = (q) => {
      const mql = orig(q);
      if (!/display-mode:\\s*standalone/.test(q)) return mql;
      return new Proxy(mql, {
        get(t, p) {
          if (p === 'matches') return true;
          const v = t[p];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    };
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
  })();
`;

/**
 * Runs the UI rules (#919) at the reference viewports, each at the default and
 * the Huge text size, in one browser. The app is emulated as installed (status
 * bar shown); phones are touch devices. The bar heights are compared across
 * the text sizes of each viewport.
 */
async function measureUiRules(
  browser: { newPage: (opts: unknown) => Promise<unknown> },
  url: string,
): Promise<UiRuleResult[]> {
  const results: UiRuleResult[] = [];
  for (const v of UI_RULE_VIEWPORTS) {
    let baseBars: ReturnType<typeof checkUiRules>['bars'] = { top: null, bottom: null };
    for (const size of UI_RULE_TEXT_SIZES) {
      const page = (await browser.newPage({
        viewport: { width: v.width, height: v.height },
        hasTouch: v.touch,
        isMobile: v.touch,
      })) as {
        addInitScript: (script: string) => Promise<void>;
        goto: (u: string, o?: unknown) => Promise<unknown>;
        waitForLoadState: (state: string, o?: unknown) => Promise<unknown>;
        evaluate: <T, A = undefined>(fn: (arg: A) => T, arg?: A) => Promise<T>;
        close: () => Promise<void>;
      };
      await page.addInitScript(STANDALONE_SCRIPT);
      const viewport = uiRuleViewportLabel(v, size.label);
      try {
        await gotoSettled(page, url);
      } catch (err) {
        await page.close();
        const message = err instanceof Error ? err.message.split('\n')[0] : String(err);
        results.push({
          viewport,
          warnings: [
            { rule: 'page-load', selector: 'html', message: `page did not load: ${message}` },
          ],
        });
        continue;
      }
      // The SDK text-size preference sets the root font size inline.
      if (size.percent !== 100) {
        await page.evaluate(
          new Function(
            `document.documentElement.style.fontSize = '${size.percent}%';`,
          ) as () => void,
        );
      }
      await page.evaluate(() => new Promise<void>((r) => setTimeout(r, 250)));
      const { warnings, bars } = await page.evaluate(checkUiRules);
      await page.close();
      if (size.percent === 100) baseBars = bars;
      else warnings.push(...compareBarHeights(baseBars, bars, size.label));
      results.push({ viewport, warnings });
    }
  }
  return results;
}

function renderCoverage(
  cov: {
    portrait: number;
    landscape: number;
    overall: number;
    brokenSizes: ViewportTestExpanded[];
  },
  matrix: ViewportTestExpanded[],
): void {
  const isTTY = Boolean(process.stdout.isTTY) && process.env.NO_COLOR !== '1';
  const c = (open: string) => (s: string) => (isTTY ? `\x1b[${open}m${s}\x1b[39m` : s);
  const ok = c('32');
  const warn = c('33');
  const bad = c('31');
  const colorize = (pct: number): ((s: string) => string) =>
    pct >= 95 ? ok : pct >= 80 ? warn : bad;

  const hasPortrait = matrix.some((t) => t.orientation === 'portrait');
  const hasLandscape = matrix.some((t) => t.orientation === 'landscape');
  process.stdout.write('Device coverage:\n');
  if (hasPortrait) {
    process.stdout.write(
      `  portrait:  ${colorize(cov.portrait)(`~${cov.portrait}%`)} of devices\n`,
    );
  }
  if (hasLandscape) {
    process.stdout.write(
      `  landscape: ${colorize(cov.landscape)(`~${cov.landscape}%`)} of devices\n`,
    );
  }
  if (hasPortrait && hasLandscape) {
    process.stdout.write(
      `  overall:   ${colorize(cov.overall)(`~${cov.overall}%`)} (worst-case across orientations)\n`,
    );
  }
}

function renderResult(r: MeasureResult): void {
  const isTTY = Boolean(process.stdout.isTTY) && process.env.NO_COLOR !== '1';
  const c = (open: string) => (s: string) => (isTTY ? `\x1b[${open}m${s}\x1b[39m` : s);
  const ok = c('32');
  const bad = c('31');
  const dim = (s: string) => (isTTY ? `\x1b[2m${s}\x1b[22m` : s);

  if (fits(r)) {
    process.stdout.write(`  ${ok('✓')} ${r.label.padEnd(40)} ${dim(`fits cleanly`)}\n`);
    return;
  }
  const issues: string[] = [];
  if (r.scrollsX) issues.push(`scrolls horizontally (${r.scrollWidth}px > ${r.width}px)`);
  if (r.clippingElements.length > 0) {
    issues.push(`${r.clippingElements.length} element(s) clip content`);
  }
  process.stdout.write(`  ${bad('✗')} ${r.label.padEnd(40)} ${dim(issues.join(' · '))}\n`);
  // Show the worst clipping offenders. Cap at 3 per viewport to keep
  // output readable; the screenshot is the receipt for the rest.
  for (const el of r.clippingElements.slice(0, 3)) {
    const sel = el.id ? `#${el.id}` : el.cls ? `.${el.cls.split(/\s+/)[0]}` : '';
    const detail: string[] = [];
    if (el.clipsX) detail.push(`x:${el.scrollW}>${el.clientW}`);
    if (el.clipsY) detail.push(`y:${el.scrollH}>${el.clientH}`);
    process.stdout.write(`      ${dim(`<${el.tag}${sel}>`)} ${dim(detail.join(' '))}\n`);
  }
}

/**
 * The app's manifest: web/public/manifest.json, or else the inline manifest in
 * VitePWA({ manifest: {...} }) in web/vite.config.ts, the same two sources
 * `fas check` accepts (#281).
 */
export async function readManifest(dir: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(join(dir, 'web', 'public', 'manifest.json'), 'utf8');
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // fall through to the inline manifest
  }
  try {
    const vite = await readFile(join(dir, 'web', 'vite.config.ts'), 'utf8');
    if (!/\bVitePWA\s*\(/.test(vite)) return null;
    return (extractInlineManifest(vite) as Record<string, unknown> | null) ?? null;
  } catch {
    return null;
  }
}

type Browser = {
  newPage: (opts: unknown) => Promise<unknown>;
  close: () => Promise<void>;
};

async function loadPlaywright(
  targetDir: string,
): Promise<{ launch: () => Promise<Browser> } | null> {
  // playwright is an OPTIONAL peer dep installed in the user's project,
  // not in the CLI's own node_modules. Resolve from the target dir so
  // the user can `pnpm add -D playwright` in their app and have it Just
  // Work, rather than needing it co-located with a globally-installed CLI.
  try {
    const require = createRequire(join(targetDir, 'package.json'));
    const resolved = require.resolve('playwright');
    const mod = (await import(pathToFileURL(resolved).href)) as {
      // playwright ships CJS, so named exports surface under `default`
      // when ESM-imported. Try both shapes for forward-compat.
      chromium?: { launch: () => Promise<Browser> };
      default?: { chromium: { launch: () => Promise<Browser> } };
    };
    return mod.chromium ?? mod.default?.chromium ?? null;
  } catch {
    return null;
  }
}

function runShell(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((res, rej) => {
    // On Windows pnpm is pnpm.cmd, which spawn() only finds through a shell.
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('exit', (code) => (code === 0 ? res() : rej(new Error(`${cmd} exited ${code}`))));
    child.on('error', rej);
  });
}

async function startServer(rootDir: string, port: number): Promise<{ close: () => void }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const safe = normalize(p).replace(/^(\.\.[/\\])+/, '');
    const filePath = join(rootDir, safe);
    try {
      const s = await stat(filePath);
      if (s.isDirectory()) throw new Error('is dir');
      const body = await readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { close: () => server.close() };
}
