/**
 * Mobile-first layout check (#902): on a phone the app's top bar is the only
 * bar at the top, and content starts under it without a big decorative
 * heading (docs/ui.md, "Phones: top bar, bottom tabs, content first").
 *
 * Run it in the page at a phone width. It is a heuristic that reports
 * warnings, not failures. `fas screencheck` sends this function's source to
 * the browser, so it must stay self-contained: no imports, no module-level
 * references.
 */

export interface MobileLayoutWarning {
  /** `second-top-bar`: a row of controls, or the app name/logo, directly under the top bar.
   *  `large-heading`: the screen's first visible heading is bigger than `maxHeadingPx`. */
  rule: 'second-top-bar' | 'large-heading';
  /** Best-effort selector: tag, then id or first class. */
  selector: string;
  message: string;
}

export interface MobileLayoutOptions {
  /** The app's name (manifest `short_name` or `name`), to catch it repeated under the top bar. */
  appName?: string;
  /** Largest acceptable computed font size of the first heading, in px. Default 28. */
  maxHeadingPx?: number;
}

export function checkMobileLayout(options: MobileLayoutOptions = {}): MobileLayoutWarning[] {
  const maxHeadingPx = options.maxHeadingPx ?? 28;
  // A row "directly below" the top bar starts within this many px of its bottom edge.
  const rowGap = 24;
  // Taller than this, a block is page content rather than a bar.
  const rowMaxHeight = 72;
  const controlSelector =
    'button, a[href], [role="button"], [role="tab"], input[type="button"], input[type="submit"]';

  const warnings: MobileLayoutWarning[] = [];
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

  const header = Array.from(document.querySelectorAll('header, [role="banner"]')).find(
    (el) => visible(el) && Math.abs(el.getBoundingClientRect().top) <= 2,
  );

  if (header) {
    const barBottom = header.getBoundingClientRect().bottom;
    const name = options.appName?.trim().toLowerCase() ?? '';
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (header.contains(el) || el.contains(header)) continue;
      // The Shell's offline banner and toasts are announcements, not bars.
      if (el.closest('[role="status"], [role="alert"], [aria-live]')) continue;
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top < barBottom - 2 || r.top > barBottom + rowGap) continue;
      if (r.height > rowMaxHeight || r.width < window.innerWidth / 2) continue;
      const controls = Array.from(el.querySelectorAll(controlSelector)).filter(visible);
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
      const repeatsName = name !== '' && text.includes(name) && text.length <= name.length + 40;
      if (controls.length < 2 && !repeatsName) continue;
      warnings.push({
        rule: 'second-top-bar',
        selector: describe(el),
        message: repeatsName
          ? `repeats the app name "${options.appName}" in a strip under the top bar; drop it, the top bar is the app's frame`
          : `${controls.length} controls in a row under the top bar; move tabs and actions into the top bar (Shell headerActions)`,
      });
      break;
    }
  }

  const scope = document.querySelector('main') ?? document.body;
  const heading = Array.from(scope.querySelectorAll('h1, h2, [role="heading"]')).find(
    (el) => !header?.contains(el) && visible(el),
  );
  if (heading) {
    const size = Number.parseFloat(getComputedStyle(heading).fontSize);
    if (size > maxHeadingPx) {
      warnings.push({
        rule: 'large-heading',
        selector: describe(heading),
        message: `first heading is ${Math.round(size)}px (over ${maxHeadingPx}px); start with content and keep the h1 visually hidden`,
      });
    }
  }

  return warnings;
}
