/**
 * UI-rules check (#919): the recurring UI bugs across FAS apps, measured in a
 * real page. `fas screencheck` runs it at phone, small phone, landscape phone
 * and desktop, at the default and the Huge (175%) text size, and compares the
 * header's boxes between the two text sizes.
 *
 * Like `checkMobileLayout`, `checkUiRules` runs in the page: the CLI sends its
 * source to the browser, so it must stay self-contained (no imports, no
 * module-level references). It reports warnings, never failures.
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
  | 'page-load';

export interface UiRuleWarning {
  rule: UiRule;
  /** Best-effort selector: tag, then id or first class. */
  selector: string;
  message: string;
}

/** One element of the top bar, keyed by its child-index path from the `header`. */
export interface UiHeaderBox {
  key: string;
  selector: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface UiRulesResult {
  warnings: UiRuleWarning[];
  headerBoxes: UiHeaderBox[];
}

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
  const minTarget = 44;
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

  // Horizontal overflow of the page.
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    warnings.push({
      rule: 'horizontal-overflow',
      selector: 'html',
      message: `page scrolls sideways (${root.scrollWidth}px content in a ${root.clientWidth}px viewport)`,
    });
  }

  // The top bar: 49px, and a snapshot of every element's box.
  const headerBoxes: UiHeaderBox[] = [];
  const header = Array.from(document.querySelectorAll('header, [role="banner"]')).find(
    (el) => visible(el) && Math.abs(el.getBoundingClientRect().top) <= 2,
  );
  if (header) {
    const hr = header.getBoundingClientRect();
    if (Math.abs(hr.height - headerHeight) > tol) {
      warnings.push({
        rule: 'header-height',
        selector: describe(header),
        message: `top bar is ${px(hr.height)}px tall, expected ${headerHeight}px`,
      });
    }
    const walk = (el: Element, key: string): void => {
      const r = el.getBoundingClientRect();
      headerBoxes.push({
        key,
        selector: describe(el),
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
      });
      Array.from(el.children).forEach((child, i) => {
        walk(child, `${key}.${i}`);
      });
    };
    walk(header, '0');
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

  return { warnings, headerBoxes };
}

/**
 * Header elements whose box (position and size) differs between two text
 * sizes. The top bar must not follow the text-size setting; only page
 * content does. Runs in Node on the two `headerBoxes` snapshots.
 */
export function compareHeaderBoxes(
  base: readonly UiHeaderBox[],
  scaled: readonly UiHeaderBox[],
  textLabel: string,
  maxReported = 5,
): UiRuleWarning[] {
  const tol = 1;
  const scaledByKey = new Map(scaled.map((b) => [b.key, b]));
  const baseKeys = new Set(base.map((b) => b.key));
  const fmt = (b: UiHeaderBox): string => `${Math.round(b.width)}x${Math.round(b.height)}`;
  const changed: UiRuleWarning[] = [];
  for (const b of base) {
    const s = scaledByKey.get(b.key);
    if (!s) {
      changed.push({
        rule: 'header-text-size',
        selector: b.selector,
        message: `top bar element disappears at ${textLabel}`,
      });
      continue;
    }
    const moved =
      Math.abs(b.left - s.left) > tol ||
      Math.abs(b.top - s.top) > tol ||
      Math.abs(b.width - s.width) > tol ||
      Math.abs(b.height - s.height) > tol;
    if (!moved) continue;
    changed.push({
      rule: 'header-text-size',
      selector: b.selector,
      message: `top bar element changes its box at ${textLabel} (${fmt(b)} at ${Math.round(b.left)},${Math.round(b.top)} becomes ${fmt(s)} at ${Math.round(s.left)},${Math.round(s.top)}); the top bar must not follow the text size`,
    });
  }
  for (const s of scaled) {
    if (!baseKeys.has(s.key)) {
      changed.push({
        rule: 'header-text-size',
        selector: s.selector,
        message: `top bar element appears at ${textLabel}`,
      });
    }
  }
  if (changed.length <= maxReported) return changed;
  const rest = changed.length - maxReported;
  return [
    ...changed.slice(0, maxReported),
    {
      rule: 'header-text-size',
      selector: 'header',
      message: `and ${rest} more top bar element(s) change at ${textLabel}`,
    },
  ];
}
