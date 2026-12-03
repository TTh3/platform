// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkUiRules, compareHeaderBoxes, type UiRule } from './index.js';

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

function setMedia(touchLandscape: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: touchLandscape,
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
  setMedia(false);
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

  it('snapshots every header element box', () => {
    document.body.innerHTML = '<header><nav><a href="/">A</a><a href="/b">B</a></nav></header>';
    place('header', { top: 0, height: 49 });
    place('nav', { top: 2, height: 44, width: 200 });
    place('a', { top: 2, height: 44, width: 44 });
    const { headerBoxes } = checkUiRules();
    expect(headerBoxes.map((b) => b.key)).toEqual(['0', '0.0', '0.0.0', '0.0.1']);
    expect(headerBoxes[1]).toMatchObject({ selector: 'nav', width: 200, height: 44 });
  });
});

describe('compareHeaderBoxes (header-text-size)', () => {
  const box = (key: string, width: number, left = 0) => ({
    key,
    selector: `el${key}`,
    left,
    top: 0,
    width,
    height: 44,
  });

  it('passes identical boxes', () => {
    expect(
      compareHeaderBoxes(
        [box('0', 390), box('0.0', 44)],
        [box('0', 390), box('0.0', 44)],
        'Huge text',
      ),
    ).toEqual([]);
  });

  it('flags an element whose size changes', () => {
    const w = compareHeaderBoxes(
      [box('0', 390), box('0.0', 44)],
      [box('0', 390), box('0.0', 77)],
      'Huge text',
    );
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ rule: 'header-text-size', selector: 'el0.0' });
    expect(w[0]?.message).toContain('44x44');
    expect(w[0]?.message).toContain('77x44');
  });

  it('flags an element that moves', () => {
    const w = compareHeaderBoxes([box('0.0', 44, 10)], [box('0.0', 44, 40)], 'Huge text');
    expect(w).toHaveLength(1);
  });

  it('flags elements that appear or disappear', () => {
    const w = compareHeaderBoxes(
      [box('0', 390), box('0.1', 44)],
      [box('0', 390), box('0.2', 44)],
      'Huge text',
    );
    expect(w.map((x) => x.message)).toEqual([
      'top bar element disappears at Huge text',
      'top bar element appears at Huge text',
    ]);
  });

  it('tolerates sub-pixel differences and caps the report', () => {
    expect(compareHeaderBoxes([box('0', 390)], [box('0', 390.6)], 'Huge text')).toEqual([]);
    const base = Array.from({ length: 8 }, (_, i) => box(`0.${i}`, 44));
    const scaled = Array.from({ length: 8 }, (_, i) => box(`0.${i}`, 80));
    const w = compareHeaderBoxes(base, scaled, 'Huge text');
    expect(w).toHaveLength(6);
    expect(w[5]?.message).toContain('3 more');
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
