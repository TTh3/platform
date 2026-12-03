/**
 * Quality reporter for FreeAppStore / FreeGameStore apps.
 *
 * When an app is loaded inside an iframe (i.e. by the platform Quality
 * Dashboard at https://freeappstore.online/quality), this reporter posts
 * viewport / overflow / clipping metrics back to the parent so the
 * dashboard can audit layout fit at every reference viewport without
 * needing same-origin DOM access.
 *
 * In production (top-level navigation) the reporter is a no-op — there's
 * no parent to receive messages, so we don't waste CPU.
 *
 * Privacy note: posts contain ONLY viewport / DOM-shape numbers. No URLs
 * (parent already knows), no localStorage, no user content, no identifiers.
 * Apps remain fully privacy-first; this is structural metadata for QA only.
 *
 * Cooperation contract: the platform's audit treats apps that import this
 * reporter (and respond to dashboard probes) as audit-cooperative. Apps
 * that ship without it can still be listed but won't get a Quality Index
 * badge — opt-out is allowed but visible.
 */

export {
  checkMobileLayout,
  type MobileLayoutOptions,
  type MobileLayoutWarning,
} from './mobile-layout.js';
export {
  checkUiRules,
  compareBarHeights,
  UI_FAIL_RULES,
  UI_RULE_TEXT_SIZES,
  UI_RULE_VIEWPORTS,
  type UiBarHeights,
  type UiRule,
  type UiRulesResult,
  type UiRuleTextSize,
  type UiRuleViewport,
  type UiRuleWarning,
} from './ui-rules.js';

export interface ViewportReport {
  type: 'fas:quality';
  schema: 1;
  /** ms since epoch when the snapshot was taken. */
  capturedAt: number;
  /** Top-level subdomain (e.g. "tetris" from tetris.freegamestore.online). */
  appId: string;
  /** Viewport size as the iframe sees it (parent sets this). */
  viewport: { width: number; height: number };
  /** Document scroll vs viewport — if scrollWidth > clientWidth, the page scrolls horizontally. */
  document: {
    scrollWidth: number;
    scrollHeight: number;
    clientWidth: number;
    clientHeight: number;
    scrollsX: boolean;
    scrollsY: boolean;
  };
  /** Inner-clipping: any element with overflow:hidden|clip whose content overflows its box. */
  clipping: ClippingHit[];
  /** Color scheme the app currently believes it's in (light | dark | unknown). */
  colorScheme: 'light' | 'dark' | 'unknown';
  /** Whether prefers-reduced-motion is set. */
  reducedMotion: boolean;
  /** SDK / reporter version that produced this. Lets the dashboard
   *  detect / migrate when the schema changes. */
  reporterVersion: string;
}

export interface ClippingHit {
  /** CSS-ish selector best-effort: tag + first class or id. */
  selector: string;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
  clipsX: boolean;
  clipsY: boolean;
}

const REPORTER_VERSION = '0.1.0';
const TOLERANCE_PX = 1;
const MAX_CLIPPING_HITS = 20;

/**
 * Whether the page should report. Returns false when:
 * - There's no `window.parent` (Node / SSR)
 * - The page is loaded top-level (no parent to talk to)
 * - The user has set window.__FAS_QUALITY_DISABLE = true (for embeds where
 *   the host is hostile — e.g. an iframe embed on a third-party site that
 *   we don't want to leak metrics to).
 */
function shouldReport(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.parent === window) return false;
  if ((window as unknown as { __FAS_QUALITY_DISABLE?: boolean }).__FAS_QUALITY_DISABLE)
    return false;
  return true;
}

/**
 * Synchronously snapshot the current layout state. Cheap (single DOM walk)
 * but called frequently during resize, so we cap clipping hits.
 */
export function snapshot(): ViewportReport {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const w = typeof window !== 'undefined' ? window : (undefined as unknown as Window);

  const fallback = (): ViewportReport => ({
    type: 'fas:quality',
    schema: 1,
    capturedAt: Date.now(),
    appId: '',
    viewport: { width: 0, height: 0 },
    document: {
      scrollWidth: 0,
      scrollHeight: 0,
      clientWidth: 0,
      clientHeight: 0,
      scrollsX: false,
      scrollsY: false,
    },
    clipping: [],
    colorScheme: 'unknown',
    reducedMotion: false,
    reporterVersion: REPORTER_VERSION,
  });

  if (!root) return fallback();

  const clipping: ClippingHit[] = [];
  // Walk all elements once; flag those with overflow:hidden|clip whose
  // content is larger than their box. This catches the common case where
  // a fixed-pixel container clips its child content but the document
  // itself doesn't scroll — invisible clipping that breaks UX without
  // tripping a naive scrollWidth check.
  const all = document.querySelectorAll('*');
  for (let i = 0; i < all.length && clipping.length < MAX_CLIPPING_HITS; i++) {
    const el = all[i] as HTMLElement;
    const cs = getComputedStyle(el);
    const ovx = cs.overflowX;
    const ovy = cs.overflowY;
    const xClipped =
      (ovx === 'hidden' || ovx === 'clip') && el.scrollWidth > el.clientWidth + TOLERANCE_PX;
    const yClipped =
      (ovy === 'hidden' || ovy === 'clip') && el.scrollHeight > el.clientHeight + TOLERANCE_PX;
    if (!xClipped && !yClipped) continue;
    const idPart = el.id ? `#${el.id}` : '';
    const classPart =
      el.className && typeof el.className === 'string'
        ? `.${el.className.split(/\s+/).filter(Boolean)[0] ?? ''}`
        : '';
    clipping.push({
      selector: `${el.tagName.toLowerCase()}${idPart}${classPart}`,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
      clipsX: xClipped,
      clipsY: yClipped,
    });
  }

  const colorScheme: 'light' | 'dark' | 'unknown' =
    typeof matchMedia === 'function'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : 'unknown';
  const reducedMotion =
    typeof matchMedia === 'function'
      ? matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;

  // App ID is the leftmost subdomain on a *.freeappstore.online or
  // *.freegamestore.online host; bare domains (local dev, custom domains)
  // get the empty string and the dashboard falls back to the iframe URL.
  const host = w.location.hostname;
  const m = /^([^.]+)\.(?:freeappstore|freegamestore)\.online$/.exec(host);
  const appId = m?.[1] ?? '';

  return {
    type: 'fas:quality',
    schema: 1,
    capturedAt: Date.now(),
    appId,
    viewport: { width: w.innerWidth, height: w.innerHeight },
    document: {
      scrollWidth: root.scrollWidth,
      scrollHeight: root.scrollHeight,
      clientWidth: root.clientWidth,
      clientHeight: root.clientHeight,
      scrollsX: root.scrollWidth > root.clientWidth + TOLERANCE_PX,
      scrollsY: root.scrollHeight > root.clientHeight + TOLERANCE_PX,
    },
    clipping,
    colorScheme,
    reducedMotion,
    reporterVersion: REPORTER_VERSION,
  };
}

interface ReporterHandle {
  /** Stop reporting and detach all listeners. */
  stop(): void;
  /** Force a snapshot + post immediately (e.g. after a layout change). */
  reportNow(): void;
}

/**
 * The reference device matrix. Each entry pairs a viewport size with the
 * cumulative device share at that width (percent of devices whose viewport
 * is ≥ this wide). Used for both the CLI screencheck and the dashboard so
 * scores are computed identically. Numbers blend StatCounter + caniuse.
 */
export const REFERENCE_VIEWPORTS: ReadonlyArray<{
  width: number;
  height: number;
  label: string;
  orientation: 'portrait' | 'landscape';
  /** Cumulative share: % of devices with viewport width ≥ this size. */
  share: number;
  kind: 'phone' | 'tablet';
}> = [
  {
    width: 320,
    height: 568,
    label: 'iPhone SE',
    orientation: 'portrait',
    share: 99,
    kind: 'phone',
  },
  { width: 360, height: 800, label: 'Android', orientation: 'portrait', share: 96, kind: 'phone' },
  {
    width: 393,
    height: 852,
    label: 'iPhone 15',
    orientation: 'portrait',
    share: 92,
    kind: 'phone',
  },
  {
    width: 414,
    height: 896,
    label: 'iPhone 11 PM',
    orientation: 'portrait',
    share: 88,
    kind: 'phone',
  },
  { width: 600, height: 800, label: 'Tablet', orientation: 'portrait', share: 60, kind: 'tablet' },
  { width: 768, height: 1024, label: 'iPad', orientation: 'portrait', share: 35, kind: 'tablet' },
  {
    width: 1024,
    height: 1366,
    label: 'iPad Pro',
    orientation: 'portrait',
    share: 20,
    kind: 'tablet',
  },
  {
    width: 568,
    height: 320,
    label: 'iPhone SE land.',
    orientation: 'landscape',
    share: 99,
    kind: 'phone',
  },
  {
    width: 667,
    height: 375,
    label: 'iPhone 8 land.',
    orientation: 'landscape',
    share: 96,
    kind: 'phone',
  },
  {
    width: 736,
    height: 414,
    label: 'iPhone+ land.',
    orientation: 'landscape',
    share: 88,
    kind: 'phone',
  },
  {
    width: 800,
    height: 600,
    label: 'Tablet land.',
    orientation: 'landscape',
    share: 60,
    kind: 'tablet',
  },
  {
    width: 1024,
    height: 768,
    label: 'iPad land.',
    orientation: 'landscape',
    share: 35,
    kind: 'tablet',
  },
  {
    width: 1366,
    height: 1024,
    label: 'iPad Pro land.',
    orientation: 'landscape',
    share: 20,
    kind: 'tablet',
  },
];

/**
 * Compute Quality Index from a per-viewport pass/fail map.
 *
 * Cumulative share is the percentage of devices with viewport WIDTH ≥
 * this size. So consecutive widths form non-overlapping buckets:
 *
 *   bucket[i] share = share[i] − share[i+1]   for i < N-1
 *   bucket[N-1]      = share[N-1]              (everything ≥ widest)
 *
 * The Index sums the bucket-shares of every PASSING viewport. This
 * correctly handles the "gap in the middle" case our naive max-share
 * formula got wrong: e.g. layout that passes at 568 but fails at 667/736
 * and passes again at 1024+ should NOT score 99% — it scores roughly
 * (99-96) + (60-35) + (35-20) + 20 = 63%.
 *
 * For multi-orientation apps the score is the LOWER of the two
 * orientations (worst-case across orientations), since real users
 * encounter both.
 *
 * @param matrix viewports the audit considered (typically REFERENCE_VIEWPORTS, but callers can scope to a subset)
 * @param passingKeys set of `${orientation}:${width}x${height}` keys that passed
 */
export function computeQualityIndex(
  matrix: ReadonlyArray<{
    width: number;
    height: number;
    orientation: 'portrait' | 'landscape';
    share: number;
  }>,
  passingKeys: ReadonlySet<string>,
): { portrait: number; landscape: number; overall: number } {
  const score = (orientation: 'portrait' | 'landscape'): number => {
    // Sort by width ASCENDING (shares descending). Buckets are then:
    //   [W0, W1): share[W0] − share[W1]   (devices in the narrowest range)
    //   [W1, W2): share[W1] − share[W2]
    //   ...
    //   [Wn, ∞):  share[Wn]               (everything ≥ widest test point)
    const inOrientation = matrix
      .filter((v) => v.orientation === orientation)
      .slice()
      .sort((a, b) => a.width - b.width);
    if (inOrientation.length === 0) return -1;
    let total = 0;
    for (let i = 0; i < inOrientation.length; i++) {
      const v = inOrientation[i]!;
      const next = inOrientation[i + 1];
      // Next viewport has SMALLER share (it's wider). Bucket =
      // current.share − next.share, except for the last (widest)
      // which is just current.share.
      const bucketShare = next ? v.share - next.share : v.share;
      const key = `${orientation}:${v.width}x${v.height}`;
      if (passingKeys.has(key)) total += bucketShare;
    }
    return Math.round(total);
  };
  const portrait = score('portrait');
  const landscape = score('landscape');
  const haveP = portrait >= 0;
  const haveL = landscape >= 0;
  let overall: number;
  if (haveP && haveL) overall = Math.min(portrait, landscape);
  else if (haveP) overall = portrait;
  else overall = Math.max(0, landscape);
  return {
    portrait: haveP ? portrait : 0,
    landscape: haveL ? landscape : 0,
    overall,
  };
}

/** Build the canonical key used by computeQualityIndex's passingKeys set. */
export function viewportKey(v: {
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
}): string {
  return `${v.orientation}:${v.width}x${v.height}`;
}

/**
 * Start the reporter. Idempotent — calling twice returns the existing
 * handle. Designed for one-line use: `initQualityReporter()` from your
 * app's main.tsx / entry. The reporter is a no-op when not iframed,
 * so leaving it on in production has zero cost.
 *
 * Channels:
 * - posts to `window.parent` with `type: 'fas:quality'`
 * - listens on `window` for `type: 'fas:quality:request'` so the parent
 *   can poll on demand (e.g. after resizing the iframe)
 */
export function initQualityReporter(): ReporterHandle {
  // Idempotency guard: parent dashboards can probe + the SDK can also
  // call this; we only want one reporter per page.
  const w = typeof window !== 'undefined' ? window : null;
  if (!w) return { stop: () => undefined, reportNow: () => undefined };
  const existing = (w as unknown as { __FAS_QUALITY_REPORTER__?: ReporterHandle })
    .__FAS_QUALITY_REPORTER__;
  if (existing) return existing;

  if (!shouldReport()) {
    // No-op handle — production page with no parent. Still install one
    // marker so a later call doesn't try to install again.
    const noop: ReporterHandle = { stop: () => undefined, reportNow: () => undefined };
    (w as unknown as { __FAS_QUALITY_REPORTER__?: ReporterHandle }).__FAS_QUALITY_REPORTER__ = noop;
    return noop;
  }

  const post = () => {
    try {
      w.parent.postMessage(snapshot(), '*');
    } catch {
      // Parent may have closed or set restrictive CSP; nothing to do.
    }
  };

  // Fire on initial layout, after fonts settle, and after any subsequent
  // resize. The 250ms delay matches what fas screencheck waits for fonts.
  // Tracked so stop() can cancel them (#283).
  const timers: ReturnType<typeof setTimeout>[] = [];
  const initialPost = () => {
    post();
    timers.push(setTimeout(post, 250));
    timers.push(setTimeout(post, 1500)); // catch late layout (web fonts, lazy images)
  };

  const onResize = () => post();
  const onMessage = (e: MessageEvent) => {
    const data = e.data as { type?: string } | null;
    if (data && data.type === 'fas:quality:request') post();
  };

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    initialPost();
  } else {
    document.addEventListener('DOMContentLoaded', initialPost, { once: true });
  }
  w.addEventListener('resize', onResize);
  w.addEventListener('message', onMessage);

  const handle: ReporterHandle = {
    stop: () => {
      for (const t of timers) clearTimeout(t);
      document.removeEventListener('DOMContentLoaded', initialPost);
      w.removeEventListener('resize', onResize);
      w.removeEventListener('message', onMessage);
      delete (w as unknown as { __FAS_QUALITY_REPORTER__?: ReporterHandle })
        .__FAS_QUALITY_REPORTER__;
    },
    reportNow: post,
  };
  (w as unknown as { __FAS_QUALITY_REPORTER__?: ReporterHandle }).__FAS_QUALITY_REPORTER__ = handle;
  return handle;
}
