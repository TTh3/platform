/**
 * UI-rules check (#919): the recurring UI bugs across FAS apps, measured in a
 * real page. `fas screencheck` runs it at phone, small phone, landscape phone
 * and desktop, at the default and the Huge (175%) text size, and compares the
 * bar heights between the two text sizes.
 *
 * Like `checkMobileLayout`, `checkUiRules` runs in the page: the CLI sends its
 * source to the browser, so it must stay self-contained (no imports, no
 * module-level references). Most findings are warnings; the objective ones in
 * `UI_FAIL_RULES` fail the `fas screencheck` run.
 */

export type UiRule =
  | 'horizontal-overflow'
  | 'header-height'
  | 'header-text-size'
  | 'status-bar-height'
  | 'status-bar-landscape'
  | 'tap-target'
  | 'input-font-size'
  | 'bottom-bar'
  | 'bottom-tab-bar'
  | 'page-load';

export interface UiRuleWarning {
  rule: UiRule;
  /** Best-effort selector: tag, then id or first class. */
  selector: string;
  message: string;
}

/** Heights of the top bar and the bottom tab bar, null when a bar is absent. */
export interface UiBarHeights {
  top: number | null;
  bottom: number | null;
}

export interface UiRulesResult {
  warnings: UiRuleWarning[];
  bars: UiBarHeights;
}

/** Rules whose findings fail the run; every other rule only warns. */
export const UI_FAIL_RULES: readonly UiRule[] = [
  'horizontal-overflow',
  'input-font-size',
  'header-height',
];

export interface UiRuleViewport {
  label: string;
  width: number;
  height: number;
  /** Emulate a phone: touch input (pointer: coarse) and a mobile viewport. */
  touch: boolean;
}

export interface UiRuleTextSize {
  label: string;
  /** Root font size, in percent, as the SDK text-size preference sets it. */
  percent: number;
}

export const UI_RULE_VIEWPORTS: readonly UiRuleViewport[] = [
  { label: 'phone', width: 390, height: 844, touch: true },
  { label: 'small phone', width: 320, height: 640, touch: true },
  { label: 'landscape phone', width: 844, height: 390, touch: true },
  { label: 'desktop', width: 1280, height: 800, touch: false },
];

export const UI_RULE_TEXT_SIZES: readonly UiRuleTextSize[] = [
  { label: 'default text', percent: 100 },
  { label: 'Huge text', percent: 175 },
];

export function checkUiRules(): UiRulesResult {
  // The Shell top bar is a fixed 49px at every text size (#908, #915).
  const headerHeight = 49;
  const statusBarMax = 16;
  const maxBarLabel = 14;
  const tabBarMax = 49;
  const minInputFont = 16;
  const tol = 0.5;

  const warnings: UiRuleWarning[] = [];
  const describe = (el: Element): string => {
    const cls =
      typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean)[0] : '';
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : cls ? `.${cls}` : ''}`;
  };
  // Visually hidden (sr-only) elements are 1x1px, so they do not count as visible.
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const px = (n: number): string => String(Math.round(n * 10) / 10);
  // 44px on a touch device (coarse pointer), 24px with a mouse (WCAG 2.2 2.5.8).
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const minTarget = coarse ? 44 : 24;
  // Text of a bar: elements that hold their own text, flagged when over the label cap.
  const oversizedLabels = (bar: Element, name: string): void => {
    for (const el of [bar, ...Array.from(bar.querySelectorAll('*'))]) {
      const hasText = Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== '',
      );
      if (!hasText || !visible(el)) continue;
      const size = Number.parseFloat(getComputedStyle(el).fontSize);
      if (size > maxBarLabel + tol) {
        warnings.push({
          rule: 'header-text-size',
          selector: describe(el),
          message: `${name} label is ${px(size)}px; labels in a bar stay at ${maxBarLabel}px or less at every text size`,
        });
      }
    }
  };

  // Horizontal overflow of the page.
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    warnings.push({
      rule: 'horizontal-overflow',
      selector: 'html',
      message: `page scrolls sideways (${root.scrollWidth}px content in a ${root.clientWidth}px viewport)`,
    });
  }

  // The top bar: 49px, and no label over the cap.
  const barHeights: UiBarHeights = { top: null, bottom: null };
  const header = Array.from(document.querySelectorAll('header, [role="banner"]')).find(
    (el) => visible(el) && Math.abs(el.getBoundingClientRect().top) <= 2,
  );
  if (header) {
    const hr = header.getBoundingClientRect();
    barHeights.top = hr.height;
    if (Math.abs(hr.height - headerHeight) > tol) {
      warnings.push({
        rule: 'header-height',
        selector: describe(header),
        message: `top bar is ${px(hr.height)}px tall, expected ${headerHeight}px`,
      });
    }
    oversizedLabels(header, 'top bar');
  }

  // The bottom tab bar: a fixed nav[aria-label="Main"] at the bottom of the viewport.
  const tabBar = Array.from(document.querySelectorAll('nav[aria-label="Main"]')).find((el) => {
    if (!visible(el) || getComputedStyle(el).position !== 'fixed') return false;
    const r = el.getBoundingClientRect();
    return r.top > window.innerHeight / 2 && r.bottom >= window.innerHeight - 2;
  });
  if (tabBar) {
    const tr = tabBar.getBoundingClientRect();
    barHeights.bottom = tr.height;
    if (window.innerWidth < 640) {
      const status = document.querySelector('[data-fas-status-bar]');
      if (
        status &&
        getComputedStyle(status).display !== 'none' &&
        status.getBoundingClientRect().height > 0
      ) {
        warnings.push({
          rule: 'bottom-tab-bar',
          selector: describe(status),
          message:
            'status bar is rendered with a bottom tab bar; the tab bar owns the bottom strip, so the status bar must not render',
        });
      }
      if (tr.height > tabBarMax + tol) {
        warnings.push({
          rule: 'bottom-tab-bar',
          selector: describe(tabBar),
          message: `bottom tab bar is ${px(tr.height)}px tall, expected at most ${tabBarMax}px`,
        });
      }
    }
    oversizedLabels(tabBar, 'bottom tab bar');
  }

  // The installed status bar: at most 16px, and gone on a touch device in landscape.
  const statusBar = document.querySelector('[data-fas-status-bar]');
  if (statusBar) {
    const sr = statusBar.getBoundingClientRect();
    const shown = getComputedStyle(statusBar).display !== 'none' && sr.height > 0;
    const touchLandscape = window.matchMedia(
      '(orientation: landscape) and (pointer: coarse)',
    ).matches;
    if (shown && touchLandscape) {
      warnings.push({
        rule: 'status-bar-landscape',
        selector: describe(statusBar),
        message: 'status bar is visible on a touch device in landscape; hide it there',
      });
    } else if (shown && sr.height > statusBarMax + tol) {
      warnings.push({
        rule: 'status-bar-height',
        selector: describe(statusBar),
        message: `status bar is ${px(sr.height)}px tall, expected at most ${statusBarMax}px`,
      });
    }
  }

  // Tap targets of at least 44x44.
  const targets = new Map<string, { el: Element; count: number; w: number; h: number }>();
  const targetSelector = 'button, a[href], input:not([type="hidden"]), select, [role="button"]';
  for (const el of Array.from(document.querySelectorAll(targetSelector))) {
    if (el.closest('[data-fas-status-bar]') || !visible(el)) continue;
    // A link inside running text is as big as its line; skip it.
    if (
      el.tagName === 'A' &&
      getComputedStyle(el).display === 'inline' &&
      el.closest('p, li, dd, blockquote, figcaption, td')
    ) {
      continue;
    }
    let r = el.getBoundingClientRect();
    // A checkbox or radio is tapped through its label.
    const label =
      el.closest('label') ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);
    if (label && visible(label)) {
      const lr = label.getBoundingClientRect();
      if (lr.width * lr.height > r.width * r.height) r = lr;
    }
    if (r.width >= minTarget - tol && r.height >= minTarget - tol) continue;
    const selector = describe(el);
    const entry = targets.get(selector) ?? { el, count: 0, w: r.width, h: r.height };
    entry.count += 1;
    if (r.width * r.height < entry.w * entry.h) {
      entry.w = r.width;
      entry.h = r.height;
    }
    targets.set(selector, entry);
  }
  targets.forEach((entry, selector) => {
    warnings.push({
      rule: 'tap-target',
      selector,
      message: `${entry.count === 1 ? 'tap target is' : `${entry.count} tap targets are`} under ${minTarget}x${minTarget}px (smallest ${px(entry.w)}x${px(entry.h)})`,
    });
  });

  // Text fields under 16px make iOS zoom the page on focus.
  const noText = /^(checkbox|radio|button|submit|reset|image|range|color|file|hidden)$/;
  const fields = new Map<string, { count: number; size: number }>();
  for (const el of Array.from(document.querySelectorAll('input, select, textarea'))) {
    if (el instanceof HTMLInputElement && noText.test(el.type)) continue;
    if (!visible(el)) continue;
    const size = Number.parseFloat(getComputedStyle(el).fontSize);
    if (!(size < minInputFont)) continue;
    const selector = describe(el);
    const entry = fields.get(selector) ?? { count: 0, size };
    entry.count += 1;
    entry.size = Math.min(entry.size, size);
    fields.set(selector, entry);
  }
  fields.forEach((entry, selector) => {
    warnings.push({
      rule: 'input-font-size',
      selector,
      message: `${entry.count === 1 ? 'field has' : `${entry.count} fields have`} a font size of ${px(entry.size)}px; under ${minInputFont}px iOS zooms the page on focus`,
    });
  });

  // Content must scroll clear of fixed and sticky bottom bars.
  const isScroller = (el: Element): boolean => {
    const oy = getComputedStyle(el).overflowY;
    return (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1;
  };
  const scrollers: Array<{ el: Element; top: number }> = [];
  const page = document.scrollingElement ?? root;
  scrollers.push({ el: page, top: page.scrollTop });
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (isScroller(el)) scrollers.push({ el, top: el.scrollTop });
  }
  for (const s of scrollers) s.el.scrollTop = s.el.scrollHeight;

  const bars = Array.from(document.body.querySelectorAll('*')).filter((el) => {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'sticky') return false;
    if (cs.bottom === 'auto' || !visible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.top > window.innerHeight / 2 && r.bottom >= window.innerHeight - 2;
  });
  const overlapped = new Set<string>();
  for (const bar of bars) {
    const br = bar.getBoundingClientRect();
    let lowest = 0;
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (el.children.length > 0 || bar.contains(el) || el.contains(bar)) continue;
      if (!visible(el)) continue;
      const pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky' || el.closest('[data-fas-status-bar]')) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= br.left || r.left >= br.right) continue;
      // A content box cut off by a scroll container ends at the container's edge.
      let bottom = r.bottom;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.position === 'fixed' || cs.position === 'sticky') break;
        if (cs.overflowY !== 'visible') bottom = Math.min(bottom, a.getBoundingClientRect().bottom);
      }
      if (bottom > r.top + 1) lowest = Math.max(lowest, bottom);
    }
    if (lowest > br.top + 1) {
      const selector = describe(bar);
      if (overlapped.has(selector)) continue;
      overlapped.add(selector);
      warnings.push({
        rule: 'bottom-bar',
        selector,
        message: `content cannot scroll clear of this bottom bar: scrolled to the end it still reaches ${px(lowest)}px, the bar starts at ${px(br.top)}px; pad the scroll area by the bar's height`,
      });
    }
  }
  for (const s of scrollers) s.el.scrollTop = s.top;

  return { warnings, bars: barHeights };
}

/**
 * Bars whose height differs between two text sizes. The top and bottom bars
 * are a fixed height at every text size; only labels may grow, up to a cap.
 * Runs in Node on the two `bars` snapshots.
 */
export function compareBarHeights(
  base: UiBarHeights,
  scaled: UiBarHeights,
  textLabel: string,
): UiRuleWarning[] {
  const tol = 1;
  const warnings: UiRuleWarning[] = [];
  for (const [key, name, selector] of [
    ['top', 'top bar', 'header'],
    ['bottom', 'bottom tab bar', 'nav'],
  ] as const) {
    const b = base[key];
    const s = scaled[key];
    if (b === null && s === null) continue;
    if (b === null || s === null || Math.abs(b - s) > tol) {
      const fmt = (h: number | null): string => (h === null ? 'absent' : `${Math.round(h)}px`);
      warnings.push({
        rule: 'header-text-size',
        selector,
        message: `${name} height changes at ${textLabel} (${fmt(b)} becomes ${fmt(s)}); bars keep a fixed height at every text size`,
      });
    }
  }
  return warnings;
}
