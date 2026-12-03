// @vitest-environment happy-dom
// Shell's main navigation (#88): given `nav`, the default Shell renders a
// `<nav aria-label="Main">` in its topbar with the current route marked; with no
// `nav` it renders exactly as before.

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FreeAppStore } from '../index.js';
import { Shell } from './layout.js';
import { activeHref, NavBar, type NavItem } from './navbar.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: NavItem[] = [
  { label: 'Home', href: '/' },
  { label: 'Notes', href: '/notes' },
  { label: 'Settings', href: '/settings' },
];

const currentHrefs = (html: string) =>
  [...html.matchAll(/<a href="([^"]+)" aria-current="page"/g)].map((m) => m[1]);

describe('NavBar markup', () => {
  it('renders a <nav aria-label="Main"> landmark with one link per item', () => {
    const html = renderToStaticMarkup(<NavBar items={ITEMS} currentPath="/" />);
    expect(html).toMatch(/^<nav aria-label="Main"/);
    expect(html.match(/<a /g)).toHaveLength(3);
    expect(html).toContain('href="/notes"');
  });

  it('marks exactly the current item with aria-current="page", matching nested routes to their section', () => {
    const current = (path: string) =>
      currentHrefs(renderToStaticMarkup(<NavBar items={ITEMS} currentPath={path} />));
    expect(current('/')).toEqual(['/']);
    expect(current('/notes')).toEqual(['/notes']);
    expect(current('/notes/42')).toEqual(['/notes']);
    expect(current('/notesx')).toEqual([]);
    expect(current('/unknown')).toEqual([]);
  });

  it('has a labelled menu button that controls the list, collapsed by default', () => {
    const html = renderToStaticMarkup(<NavBar items={ITEMS} currentPath="/" />);
    const controls = /aria-expanded="false" aria-controls="([^"]+)" aria-label="Menu"/.exec(html);
    expect(controls).not.toBeNull();
    expect(html).toContain(`<ul id="${controls?.[1]}"`);
    expect(html).toContain('data-open="false"');
  });

  it('keeps up to four icon + word items in the bar on phones, with no menu button (#885)', () => {
    const icon = <svg aria-hidden="true" />;
    const withIcons = ITEMS.map((item) => ({ ...item, icon }));
    const html = renderToStaticMarkup(<NavBar items={withIcons} currentPath="/notes" />);
    expect(html).not.toContain('aria-label="Menu"');
    expect(html).toContain('fas-nav--inline');
    expect(html.match(/<a /g)).toHaveLength(3);
    expect(currentHrefs(html)).toEqual(['/notes']);
    // A fifth item, or one without an icon, folds back into the menu.
    const five = [
      ...withIcons,
      { label: 'More', href: '/more', icon },
      { label: 'Help', href: '/help', icon },
    ];
    expect(renderToStaticMarkup(<NavBar items={five} />)).toContain('aria-label="Menu"');
    expect(
      renderToStaticMarkup(<NavBar items={[...withIcons, { label: 'Plain', href: '/p' }]} />),
    ).toContain('aria-label="Menu"');
  });

  it('renders nothing when there are no items', () => {
    expect(renderToStaticMarkup(<NavBar items={[]} />)).toBe('');
  });

  it('ships 44px targets, visible focus and the small-screen collapse, on tokens only', () => {
    const html = renderToStaticMarkup(<NavBar items={ITEMS} />);
    expect(html).toContain('h-[44px]');
    expect(html).toContain('focus-visible:outline-accent');
    expect(html).toContain('sm:hidden');
    expect(html).toContain('hidden translate-x-full sm:flex');
    expect(html).toContain('bg-popover');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it('activeHref prefers the longest matching prefix and never matches "/" by prefix', () => {
    const nested = [
      { label: 'a', href: '/a' },
      { label: 'ab', href: '/a/b' },
    ];
    expect(activeHref(nested, '/a/b/c')).toBe('/a/b');
    expect(activeHref(ITEMS, '/settings/profile')).toBe('/settings');
    expect(activeHref(ITEMS, '/x')).toBeNull();
  });
});

// ── mounted in a DOM ─────────────────────────────────────────────

/** An SDK instance with a signed-in user. */
function fakeApp(): FreeAppStore {
  const user = { id: 'gh:1', login: 'alice', avatarUrl: null, dateOfBirth: null };
  return {
    appId: 'demo',
    auth: { user, init: async () => {}, onChange: () => () => {} },
  } as unknown as FreeAppStore;
}

let container: HTMLDivElement;
let root: Root;

async function mount(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

const navs = () => container.querySelectorAll('nav');
const link = (label: string) =>
  [...container.querySelectorAll('a')].find((a) => a.textContent === label) as HTMLAnchorElement;

beforeEach(() => {
  history.replaceState(null, '', '/');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Shell navigation (#88)', () => {
  it('sizes nothing in the topbar in rem, so the text size setting never thickens it (#908, #915)', async () => {
    await mount(
      <Shell
        app={fakeApp()}
        appName="Notes"
        nav={ITEMS}
        profileHref="/account"
        headerActions={<span />}
      >
        <p>content</p>
      </Shell>,
    );
    const header = container.querySelector('header')!;
    // The text size and theme toggles render here for an app-owned profile route (#603).
    expect(header.querySelectorAll('button[title^="Text:"]')).toHaveLength(1);
    const classes = [header, ...header.querySelectorAll('*')].flatMap((el) => [...el.classList]);
    // Tailwind's numeric spacing and size scale, and its named text sizes, are rem; px arbitrary values and 0 are not.
    const rem = classes.filter((c) =>
      /^(?:[\w-]+:)*-?(?:(?:p|m)[xytrbl]?|gap(?:-[xy])?|(?:min-|max-)?[hw]|size|text|leading|space-[xy])-(?:(?!0$)[\d.]+$|\[[^\]]*rem|(?:xs|sm|base|lg|\d?xl)$)/.test(
        c,
      ),
    );
    // Tab labels may grow with the text size up to a cap: exactly this clamp (#924).
    expect(rem.filter((c) => c !== 'text-[length:clamp(11px,0.6875rem,14px)]')).toEqual([]);
  });

  describe('navPlacement="bottom" (#924)', () => {
    const withIcons = ITEMS.map((item) => ({ ...item, icon: <svg aria-hidden="true" /> }));
    const phone = (matches: boolean) =>
      vi.spyOn(window, 'matchMedia').mockImplementation(
        (query) =>
          ({
            matches: matches && query === '(max-width: 639.98px)',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }) as unknown as MediaQueryList,
      );
    const shell = (props: Record<string, unknown> = {}) => (
      <Shell app={fakeApp()} appName="Notes" nav={withIcons} navPlacement="bottom" {...props}>
        <p>content</p>
      </Shell>
    );

    afterEach(() => vi.restoreAllMocks());

    it('below 640px the one Main nav is a fixed bottom bar outside the header, with aria-current', async () => {
      phone(true);
      await mount(shell());
      expect(navs()).toHaveLength(1);
      const nav = container.querySelector('nav[aria-label="Main"][data-fas-bottom-nav]')!;
      expect(nav).not.toBeNull();
      expect(container.querySelector('header nav')).toBeNull();
      expect(nav.classList.contains('fixed')).toBe(true);
      expect(nav.querySelectorAll('a')).toHaveLength(3);
      expect(link('Home').getAttribute('aria-current')).toBe('page');
      // Own safe areas, and the frame reserves the bar's height.
      expect(nav.classList.contains('pb-[env(safe-area-inset-bottom,0px)]')).toBe(true);
      expect(container.querySelector('main')?.parentElement?.className).toContain(
        'pb-[calc(49px+env(safe-area-inset-bottom,0px))]',
      );
      expect(container.querySelector('.fas-toast-region')?.className).toContain(
        'bottom-[calc(69px+env(safe-area-inset-bottom,0px))]',
      );
    });

    it('does not render the status bar while the bottom bar shows', async () => {
      phone(true);
      await mount(shell({ statusBar: true }));
      expect(container.querySelector('footer[data-fas-status-bar]')).toBeNull();
    });

    it('from 640px up the nav stays in the topbar', async () => {
      phone(false);
      await mount(shell());
      expect(container.querySelector('header nav[aria-label="Main"]')).not.toBeNull();
      expect(container.querySelector('[data-fas-bottom-nav]')).toBeNull();
    });

    it('is opt-in: the default keeps the nav in the topbar on a phone', async () => {
      phone(true);
      await mount(shell({ navPlacement: undefined }));
      expect(container.querySelector('[data-fas-bottom-nav]')).toBeNull();
      expect(container.querySelector('header nav[aria-label="Main"]')).not.toBeNull();
    });

    it('sizes nothing in the bar in rem except the label clamp', async () => {
      phone(true);
      await mount(shell());
      const nav = container.querySelector('nav')!;
      const classes = [nav, ...nav.querySelectorAll('*')].flatMap((el) => [...el.classList]);
      const rem = classes.filter((c) => /rem/.test(c));
      expect([...new Set(rem)]).toEqual(['text-[length:clamp(11px,0.6875rem,14px)]']);
    });
  });

  it('REGRESSION: the default Shell renders a <nav aria-label="Main"> in its topbar when nav items are supplied', async () => {
    await mount(
      <Shell app={fakeApp()} appName="Notes" nav={ITEMS}>
        <p>content</p>
      </Shell>,
    );
    const nav = container.querySelector('header nav[aria-label="Main"]');
    expect(nav).not.toBeNull();
    expect(nav?.querySelectorAll('a')).toHaveLength(3);
    expect(link('Home').getAttribute('aria-current')).toBe('page');
    expect(container.querySelector('main')?.textContent).toBe('content');
  });

  it('without nav, the Shell is unchanged: no <nav> at all', async () => {
    await mount(
      <Shell app={fakeApp()} appName="Notes">
        <p>content</p>
      </Shell>,
    );
    expect(container.querySelector('header')).not.toBeNull();
    expect(navs()).toHaveLength(0);
  });

  it('an empty nav list is the same as no nav', async () => {
    await mount(
      <Shell app={fakeApp()} nav={[]}>
        <p>content</p>
      </Shell>,
    );
    expect(navs()).toHaveLength(0);
  });

  it('renderNav replaces the built-in NavBar, in the topbar, with the items, current path and a navigate function', async () => {
    const onNavigate = vi.fn();
    const renderNav = vi.fn(({ items, currentPath, onNavigate: go }) => (
      <nav aria-label="Custom">
        {items.map((i: NavItem) => (
          <button key={i.href} type="button" onClick={() => go(i.href)}>
            {i.label}
            {i.href === currentPath ? ' (here)' : ''}
          </button>
        ))}
      </nav>
    ));
    await mount(
      <Shell app={fakeApp()} nav={ITEMS} renderNav={renderNav} onNavigate={onNavigate}>
        <p>content</p>
      </Shell>,
    );
    expect(container.querySelector('nav[aria-label="Main"]')).toBeNull();
    expect(container.querySelector('header nav[aria-label="Custom"]')).not.toBeNull();
    expect(container.textContent).toContain('Home (here)');

    const notes = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('Notes'),
    ) as HTMLButtonElement;
    await act(async () => notes.click());
    expect(onNavigate).toHaveBeenCalledWith('/notes');
    expect(container.textContent).toContain('Notes (here)');
  });

  it('with onNavigate, a plain click navigates client-side and moves aria-current', async () => {
    const onNavigate = vi.fn();
    await mount(
      <Shell app={fakeApp()} nav={ITEMS} onNavigate={onNavigate}>
        <p>content</p>
      </Shell>,
    );
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await act(async () => link('Notes').dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledWith('/notes');
    expect(link('Notes').getAttribute('aria-current')).toBe('page');
    expect(link('Home').getAttribute('aria-current')).toBeNull();
  });

  it('keeps navigation available while gating private content', async () => {
    const app = {
      appId: 'demo',
      auth: { user: null, init: async () => {}, onChange: () => () => {} },
    } as unknown as FreeAppStore;
    await mount(
      <Shell app={app} nav={ITEMS} requireAuth signIn>
        <p>content</p>
      </Shell>,
    );
    expect(navs()).toHaveLength(1);
    expect(container.textContent).toContain('Sign in to continue.');
  });
});

describe('NavBar behaviour', () => {
  it('the menu button toggles aria-expanded; Escape closes it and returns focus to the button', async () => {
    await mount(<NavBar items={ITEMS} currentPath="/" />);
    const toggle = container.querySelector('button[aria-label="Menu"]') as HTMLButtonElement;
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('nav')?.getAttribute('data-open')).toBe('true');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  it('modified clicks are left to the browser', async () => {
    const onNavigate = vi.fn();
    await mount(<NavBar items={ITEMS} onNavigate={onNavigate} />);
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    await act(async () => link('Notes').dispatchEvent(click));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(click.defaultPrevented).toBe(false);
  });

  it('without onNavigate, items are ordinary links', async () => {
    await mount(<NavBar items={ITEMS} />);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link('Notes').addEventListener('click', (e) => e.preventDefault()); // keep happy-dom from navigating
    await act(async () => link('Notes').dispatchEvent(click));
    expect(link('Home').getAttribute('aria-current')).toBe('page');
  });

  it('follows back/forward (popstate) when no currentPath is given', async () => {
    await mount(<NavBar items={ITEMS} />);
    expect(link('Home').getAttribute('aria-current')).toBe('page');
    await act(async () => {
      history.pushState(null, '', '/settings/profile');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(link('Settings').getAttribute('aria-current')).toBe('page');
    expect(link('Home').getAttribute('aria-current')).toBeNull();
  });

  it('does not inject stylesheets when mounted more than once', async () => {
    await mount(
      <>
        <NavBar items={ITEMS} currentPath="/" />
        <NavBar items={ITEMS} currentPath="/" />
      </>,
    );
    expect(document.querySelectorAll('#fas-nav-css')).toHaveLength(0);
  });
});

describe('navigation URL sweep (#339)', () => {
  it('normalizes trailing slashes and query strings when matching a section', () => {
    const items = [{ label: 'Notes', href: '/notes/' }];
    expect(activeHref(items, '/notes?sort=recent#saved')).toBe('/notes/');
    expect(activeHref(items, '/notes')).toBe('/notes/');
  });

  it('does not send external destinations to an app router', async () => {
    const navigate = vi.fn();
    await mount(
      <NavBar items={[{ label: 'Help', href: 'https://help.example/' }]} onNavigate={navigate} />,
    );
    let intercepted = false;
    document.addEventListener(
      'click',
      (event) => {
        intercepted = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => link('Help').dispatchEvent(event));
    expect(intercepted).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});

it.each(['target', 'download'])(
  'preserves native %s behavior on navigation links',
  async (attribute) => {
    const navigate = vi.fn();
    await mount(<NavBar items={ITEMS} onNavigate={navigate} />);
    link('Notes').setAttribute(attribute, attribute === 'target' ? '_blank' : 'notes.txt');
    let intercepted = false;
    document.addEventListener(
      'click',
      (event) => {
        intercepted = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => link('Notes').dispatchEvent(event));
    expect(intercepted).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  },
);
