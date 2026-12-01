// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkMobileLayout } from './index.js';

// jsdom has no layout: give elements the boxes a 390px phone would.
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

/** A Shell-like frame: 56px topbar, then main. */
function frame(main: string) {
  document.body.innerHTML = `
    <header><nav aria-label="Main"><a href="/">Songs</a><a href="/sets">Sets</a></nav>
      <div data-fas-header-actions><button aria-label="New song">+</button></div></header>
    <main id="main">${main}</main>`;
  place('header', { top: 0, height: 56 });
  place('header a, header button', { top: 6, height: 44, width: 44 });
  place('main', { top: 56, height: 700 });
}

const originalWidth = window.innerWidth;
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
});
afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true });
  document.body.innerHTML = '';
});

describe('checkMobileLayout', () => {
  it('passes one top bar with content right under it and a hidden h1', () => {
    frame(
      `<h1 class="sr-only">Songs</h1><ul class="songs"><li><button>Wonderwall</button></li></ul>`,
    );
    place('h1', { top: 56, height: 1, width: 1 });
    place('ul.songs', { top: 64, height: 400 });
    place('ul.songs button', { top: 64, height: 48 });
    expect(checkMobileLayout({ appName: 'Chordbook' })).toEqual([]);
  });

  it('flags a toolbar row of buttons under the top bar', () => {
    frame(`<div class="toolbar"><button>Library</button><button>Setlist</button><button>Import</button></div>
      <ul><li>Song</li></ul>`);
    place('.toolbar', { top: 60, height: 48 });
    place('.toolbar button', { top: 62, height: 44, width: 100 });
    const w = checkMobileLayout();
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ rule: 'second-top-bar', selector: 'div.toolbar' });
    expect(w[0]!.message).toContain('3 controls');
  });

  it('flags the app name or logo repeated in a strip under the top bar', () => {
    frame(`<div class="brand"><svg></svg><strong>Chordbook.</strong></div><p>Songs</p>`);
    place('.brand', { top: 56, height: 52 });
    const w = checkMobileLayout({ appName: 'Chordbook' });
    expect(w).toEqual([expect.objectContaining({ rule: 'second-top-bar', selector: 'div.brand' })]);
  });

  it('ignores a single control, tall content blocks and rows further down', () => {
    frame(`<div class="search"><input type="search"><button>Go</button></div>
      <div class="grid"><button>A</button><button>B</button></div>
      <div class="later"><button>C</button><button>D</button></div>`);
    place('.search', { top: 60, height: 48 });
    place('.search button', { top: 62, height: 44, width: 60 });
    place('.grid', { top: 60, height: 300 });
    place('.grid button', { top: 60, height: 140, width: 180 });
    place('.later', { top: 400, height: 48 });
    place('.later button', { top: 400, height: 44, width: 100 });
    expect(checkMobileLayout()).toEqual([]);
  });

  it('ignores the offline banner under the top bar', () => {
    frame(`<div role="status" aria-live="polite"><div class="fas-offline"><span>You're offline.</span>
      <button>Retry</button><button aria-label="Dismiss offline notice">x</button></div></div>`);
    place('[role="status"], .fas-offline', { top: 56, height: 32 });
    place('.fas-offline button', { top: 58, height: 28, width: 60 });
    expect(checkMobileLayout()).toEqual([]);
  });

  it('flags a big first heading and ignores one within the limit', () => {
    frame(`<h1 style="font-size: 40px">Find your next song</h1>`);
    place('h1', { top: 72, height: 48, width: 300 });
    expect(checkMobileLayout()).toEqual([
      expect.objectContaining({ rule: 'large-heading', selector: 'h1' }),
    ]);

    frame(`<h1 style="font-size: 24px">Songs</h1>`);
    place('h1', { top: 72, height: 30, width: 300 });
    expect(checkMobileLayout()).toEqual([]);
    expect(checkMobileLayout({ maxHeadingPx: 20 })).toHaveLength(1);
  });

  it('does nothing about rows when there is no top bar at the top', () => {
    document.body.innerHTML = `<main><div class="toolbar"><button>A</button><button>B</button></div></main>`;
    place('main', { top: 0, height: 700 });
    place('.toolbar', { top: 0, height: 48 });
    place('.toolbar button', { top: 0, height: 44, width: 100 });
    expect(checkMobileLayout()).toEqual([]);
  });
});
