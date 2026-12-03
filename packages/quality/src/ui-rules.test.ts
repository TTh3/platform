// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkUiRules, compareBarHeights, UI_FAIL_RULES, type UiRule } from './index.js';

// jsdom has no layout: give elements the boxes a real page would have.
function place(
  selector: string,
  box: { top: number; height: number; left?: number; width?: number },
) {
  for (const el of Array.from(document.querySelectorAll(selector))) {
    const left = box.left ?? 0;
    const width = box.width ?? 390;
    el.getBoundingClientRect = () =>
      ({
        top: box.top,
        bottom: box.top + box.height,
        left,
        right: left + width,
        width,
        height: box.height,
        x: left,
        y: box.top,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

function setMedia(touchLandscape: boolean, coarse = true) {
  window.matchMedia = ((query: string) => ({
    matches:
      query.includes('pointer: coarse') && !query.includes('orientation') ? coarse : touchLandscape,
    media: query,
  })) as typeof window.matchMedia;
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
}

function setRoot(scrollWidth: number, clientWidth: number) {
  const root = document.documentElement;
  Object.defineProperty(root, 'scrollWidth', { value: scrollWidth, configurable: true });
  Object.defineProperty(root, 'clientWidth', { value: clientWidth, configurable: true });
}

function rules(): UiRule[] {
  return checkUiRules().warnings.map((w) => w.rule);
}

beforeEach(() => {
  setViewport(390, 844);
  setMedia(false, true);
  setRoot(390, 390);
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('checkUiRules: clean page', () => {
  it('passes a Shell-like page', () => {
    document.body.innerHTML = `
      <header><nav><a href="/">Songs</a></nav></header>
      <main><p>Hello</p><input type="text" style="font-size:16px"></main>`;
    place('header', { top: 0, height: 49 });
    place('header nav, header a', { top: 2, height: 44, width: 44 });
    place('main', { top: 49, height: 600 });
    place('p', { top: 60, height: 20 });
    place('input', { top: 100, height: 44 });
    expect(checkUiRules().warnings).toEqual([]);
  });
});

describe('horizontal-overflow', () => {
  it('flags a page wider than the viewport', () => {
    document.body.innerHTML = '<main><p>x</p></main>';
    setRoot(520, 390);
    const w = checkUiRules().warnings;
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ rule: 'horizontal-overflow', selector: 'html' });
  });

  it('allows a 1px rounding difference', () => {
    document.body.innerHTML = '<main><p>x</p></main>';
    setRoot(391, 390);
    expect(rules()).toEqual([]);
  });
});

describe('header-height', () => {
  it('flags a top bar that is not 49px', () => {
    document.body.innerHTML = '<header><a href="/">Home</a></header><main></main>';
    place('header', { top: 0, height: 56 });
    place('a', { top: 6, height: 44, width: 44 });
    const w = checkUiRules().warnings;
    expect(w.map((x) => x.rule)).toEqual(['header-height']);
    expect(w[0]?.message).toContain('56px');
  });

  it('ignores a header that is not at the top of the page', () => {
    document.body.innerHTML = '<main><article><header>Post</header></article></main>';
    place('header', { top: 300, height: 80 });
    expect(rules()).toEqual([]);
  });

  it('reports the top bar height', () => {
    document.body.innerHTML = '<header><a href="/">A</a></header>';
    place('header', { top: 0, height: 49 });
    place('a', { top: 2, height: 44, width: 44 });
    expect(checkUiRules().bars).toEqual({ top: 49, bottom: null });
  });

  it('flags a bar label over 14px', () => {
    document.body.innerHTML =
      '<header><span class="title" style="font-size:20px">Songs</span></header>';
    place('header', { top: 0, height: 49 });
    place('.title', { top: 10, height: 28, width: 80 });
    const w = checkUiRules().warnings;
    expect(w.map((x) => x.rule)).toEqual(['header-text-size']);
    expect(w[0]?.message).toContain('20px');
  });

  it('passes a bar label at 14px', () => {
    document.body.innerHTML =
      '<header><span class="title" style="font-size:14px">Songs</span></header>';
    place('header', { top: 0, height: 49 });
    place('.title', { top: 10, height: 28, width: 80 });
    expect(rules()).toEqual([]);
  });
});

describe('compareBarHeights (header-text-size)', () => {
  it('passes unchanged heights and absent bars', () => {
    expect(compareBarHeights({ top: 49, bottom: 49 }, { top: 49, bottom: 49.4 }, 'Huge')).toEqual(
      [],
    );
    expect(
      compareBarHeights({ top: null, bottom: null }, { top: null, bottom: null }, 'H'),
    ).toEqual([]);
  });

  it('flags a bar whose height changes', () => {
    const w = compareBarHeights({ top: 49, bottom: 49 }, { top: 80, bottom: 49 }, 'Huge text');
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ rule: 'header-text-size', selector: 'header' });
    expect(w[0]?.message).toContain('49px becomes 80px');
  });

  it('flags a bar that appears or disappears', () => {
    expect(compareBarHeights({ top: 49, bottom: 49 }, { top: 49, bottom: null }, 'H')).toHaveLength(
      1,
    );
  });
});

describe('bottom-tab-bar', () => {
  const tabs = '<nav aria-label="Main" style="position:fixed;bottom:0">tabs</nav>';
  const status = '<footer data-fas-status-bar>app</footer>';

  function page(extra: string, tabHeight: number) {
    document.body.innerHTML = `<main><p class="last">end</p></main>${tabs}${extra}`;
    place('main', { top: 49, height: 795 });
    place('.last', { top: 700, height: 20 });
    place('nav', { top: 844 - tabHeight, height: tabHeight });
    place('footer', { top: 828, height: 16 });
  }

  it('passes a 49px tab bar without a status bar', () => {
    page('', 49);
    expect(rules()).toEqual([]);
    expect(checkUiRules().bars.bottom).toBe(49);
  });

  it('flags a status bar rendered with the tab bar', () => {
    page(status, 49);
    const w = checkUiRules().warnings.filter((x) => x.rule === 'bottom-tab-bar');
    expect(w).toHaveLength(1);
    expect(w[0]?.message).toContain('status bar');
  });

  it('flags a tab bar over 49px', () => {
    page('', 64);
    const w = checkUiRules().warnings.filter((x) => x.rule === 'bottom-tab-bar');
    expect(w[0]?.message).toContain('64px');
  });

  it('does not apply the phone rules on a wide screen', () => {
    setViewport(1280, 800);
    page('', 64);
    place('nav', { top: 736, height: 64 });
    expect(rules()).not.toContain('bottom-tab-bar');
  });

  it('still flags content hidden behind the tab bar', () => {
    page('', 49);
    place('.last', { top: 820, height: 20 });
    expect(rules()).toContain('bottom-bar');
  });
});

describe('failing rules', () => {
  it('fails only the objective rules', () => {
    expect([...UI_FAIL_RULES].sort()).toEqual([
      'header-height',
      'horizontal-overflow',
      'input-font-size',
    ]);
  });
});

describe('status bar', () => {
  const bar = '<footer data-fas-status-bar class="status">app</footer>';

  it('passes a 16px bar', () => {
    document.body.innerHTML = `<main><p>x</p></main>${bar}`;
    place('footer', { top: 828, height: 16 });
    expect(rules()).toEqual([]);
  });

  it('flags a bar over 16px', () => {
    document.body.innerHTML = `<main><p>x</p></main>${bar}`;
    place('footer', { top: 814, height: 30 });
    const w = checkUiRules().warnings;
    expect(w.map((x) => x.rule)).toEqual(['status-bar-height']);
    expect(w[0]?.message).toContain('30px');
  });

  it('flags a bar that is visible on a touch device in landscape', () => {
    setViewport(844, 390);
    setMedia(true);
    document.body.innerHTML = `<main><p>x</p></main>${bar}`;
    place('footer', { top: 374, height: 16, width: 844 });
    expect(rules()).toEqual(['status-bar-landscape']);
  });

  it('passes a bar hidden in touch landscape', () => {
    setViewport(844, 390);
    setMedia(true);
    document.body.innerHTML = `<main><p>x</p></main><footer data-fas-status-bar style="display:none">app</footer>`;
    place('footer', { top: 0, height: 0 });
    expect(rules()).toEqual([]);
  });
});

describe('tap-target', () => {
  it('flags interactive elements under 44x44, once per selector', () => {
    document.body.innerHTML = `<main><button class="tiny">a</button><button class="tiny">b</button>
      <a href="/x" class="ok">c</a><div role="button" class="chip">d</div></main>`;
    place('.tiny', { top: 10, height: 30, width: 30 });
    place('.ok', { top: 60, height: 48, width: 120 });
    place('.chip', { top: 120, height: 32, width: 80 });
    const w = checkUiRules().warnings.filter((x) => x.rule === 'tap-target');
    expect(w.map((x) => x.selector)).toEqual(['button.tiny', 'div.chip']);
    expect(w[0]?.message).toContain('2 tap targets');
    expect(w[0]?.message).toContain('30x30');
  });

  it('uses 24px on a fine pointer', () => {
    setMedia(false, false);
    document.body.innerHTML = `<main><button class="small">a</button><button class="tiny">b</button></main>`;
    place('.small', { top: 10, height: 28, width: 28 });
    place('.tiny', { top: 60, height: 20, width: 20 });
    const w = checkUiRules().warnings.filter((x) => x.rule === 'tap-target');
    expect(w.map((x) => x.selector)).toEqual(['button.tiny']);
    expect(w[0]?.message).toContain('under 24x24px');
  });

  it('skips visually hidden elements and inline links in paragraphs', () => {
    document.body.innerHTML = `<main><a href="#main" class="skip">Skip</a>
      <p>Read the <a href="/terms" style="display:inline">terms</a> first.</p></main>`;
    place('.skip', { top: 0, height: 1, width: 1 });
    place('p', { top: 20, height: 24 });
    place('p a', { top: 20, height: 20, width: 40 });
    expect(rules()).toEqual([]);
  });

  it('counts a checkbox by its label', () => {
    document.body.innerHTML = `<main><label class="row"><input type="checkbox"> Dark</label></main>`;
    place('label', { top: 10, height: 48, width: 200 });
    place('input', { top: 20, height: 16, width: 16 });
    expect(rules()).toEqual([]);
  });

  it('ignores the platform status bar link', () => {
    document.body.innerHTML = `<main></main><footer data-fas-status-bar><a href="https://x">x.freeappstore.online</a></footer>`;
    place('footer', { top: 828, height: 16 });
    place('footer a', { top: 828, height: 15, width: 120 });
    expect(rules()).toEqual([]);
  });
});

describe('input-font-size', () => {
  it('flags text fields under 16px', () => {
    document.body.innerHTML = `<main>
      <input type="text" class="name" style="font-size:14px">
      <textarea class="note" style="font-size:12px"></textarea>
      <select class="pick" style="font-size:15px"></select>
      <input type="email" class="mail" style="font-size:16px">
      <input type="checkbox" style="font-size:10px"></main>`;
    place('input, textarea, select', { top: 10, height: 44, width: 200 });
    const w = checkUiRules().warnings.filter((x) => x.rule === 'input-font-size');
    expect(w.map((x) => x.selector)).toEqual(['input.name', 'textarea.note', 'select.pick']);
    expect(w[0]?.message).toContain('14px');
  });
});

describe('bottom-bar', () => {
  const fixedBar = `<nav class="tabs" style="position:fixed;bottom:0">tabs</nav>`;

  function page(contentBottom: number) {
    document.body.innerHTML = `<main><p class="last">end</p></main>${fixedBar}`;
    place('main', { top: 49, height: contentBottom - 49 });
    place('.last', { top: contentBottom - 20, height: 20 });
    place('.tabs', { top: 784, height: 60 });
  }

  it('flags content that stays behind a fixed bottom bar at the end of the scroll', () => {
    page(830);
    const w = checkUiRules().warnings;
    expect(w.map((x) => x.rule)).toEqual(['bottom-bar']);
    expect(w[0]?.selector).toBe('nav.tabs');
    expect(w[0]?.message).toContain('784px');
  });

  it('passes when the content ends above the bar', () => {
    page(780);
    expect(rules()).toEqual([]);
  });

  it('flags a sticky bar and clips content to its scroll container', () => {
    document.body.innerHTML = `<main style="overflow-y:auto"><p class="last">end</p></main>
      <div class="bar" style="position:sticky;bottom:0">bar</div>`;
    place('main', { top: 49, height: 795 });
    place('.last', { top: 700, height: 400 });
    place('.bar', { top: 784, height: 60 });
    expect(rules()).toEqual(['bottom-bar']);
  });

  it('ignores a fixed element that is not anchored to the bottom', () => {
    document.body.innerHTML = `<main><p class="last">end</p></main><div class="fab" style="position:fixed;top:100px">+</div>`;
    place('main', { top: 49, height: 790 });
    place('.last', { top: 800, height: 20 });
    place('.fab', { top: 100, height: 44 });
    expect(rules()).toEqual([]);
  });
});
