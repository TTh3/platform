// @vitest-environment happy-dom
// Declarative Shell settings (#896): rendered on Settings, saved on the device,
// shared with useSetting, synced across tabs.

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FreeAppStore } from '../index.js';
import { Shell, SignInPrompt } from './layout.js';
import { type SettingDefinition, useSetting } from './settings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SETTINGS: SettingDefinition[] = [
  { key: 'autoplay', label: 'Autoplay', type: 'toggle', default: true },
  { key: 'speed', label: 'Playback speed', type: 'select', options: ['1', '2'], default: '1' },
  { key: 'volume', label: 'Volume', type: 'slider', min: 0, max: 10, default: 5 },
  { key: 'nickname', label: 'Nickname', type: 'text', default: '' },
];

const app = {
  appId: 'demo',
  auth: { user: null, init: async () => {}, onChange: () => () => {}, signIn: vi.fn() },
  log: { _renderError: vi.fn() },
} as unknown as FreeAppStore;

let container: HTMLDivElement;
let root: Root;
const mount = (node: ReactNode) =>
  act(async () => {
    root.render(node);
  });
const $ = <T extends Element = HTMLElement>(selector: string) =>
  container.querySelector(selector) as T | null;

function Reader() {
  const [autoplay] = useSetting<boolean>('autoplay');
  const [speed] = useSetting<string>('speed');
  return <p data-testid="reader">{`${autoplay}/${speed}`}</p>;
}

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, '', '/settings');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Shell settings prop', () => {
  it('renders the declared settings first on Settings, before Appearance', async () => {
    await mount(
      <Shell app={app} settings={SETTINGS}>
        <Reader />
      </Shell>,
    );
    const body = $('main')?.textContent ?? '';
    expect(body).toContain('Autoplay');
    expect(body).toContain('Playback speed');
    expect(body.indexOf('Autoplay')).toBeLessThan(body.indexOf('Appearance'));
    expect(body).not.toContain('Account');
  });

  it('saves a change on the device and reads it back through useSetting', async () => {
    await mount(
      <Shell app={app} settings={SETTINGS}>
        <Reader />
      </Shell>,
    );
    await act(async () => $('[role="switch"]')?.click());
    expect(localStorage.getItem('fas:demo.settings:autoplay')).toBe('false');
    await act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === '2')?.click();
    });
    expect(localStorage.getItem('fas:demo.settings:speed')).toBe('"2"');
    // Back on the app screen the saved values are in effect, also after a remount.
    await act(async () => root.unmount());
    root = createRoot(container);
    history.replaceState(null, '', '/');
    await mount(
      <Shell app={app} settings={SETTINGS}>
        <Reader />
      </Shell>,
    );
    expect($('[data-testid="reader"]')?.textContent).toBe('false/2');
  });

  it('uses the declared default until something is saved, and ignores an invalid saved value', async () => {
    localStorage.setItem('fas:demo.settings:speed', '"9"');
    history.replaceState(null, '', '/');
    await mount(
      <Shell app={app} settings={SETTINGS}>
        <Reader />
      </Shell>,
    );
    expect($('[data-testid="reader"]')?.textContent).toBe('true/1');
  });

  it('follows a change made in another tab', async () => {
    history.replaceState(null, '', '/');
    await mount(
      <Shell app={app} settings={SETTINGS}>
        <Reader />
      </Shell>,
    );
    await act(async () => {
      localStorage.setItem('fas:demo.settings:autoplay', 'false');
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'fas:demo.settings:autoplay',
          newValue: 'false',
          storageArea: localStorage,
        }),
      );
    });
    expect($('[data-testid="reader"]')?.textContent).toBe('false/1');
  });

  it('throws a clear error for a key that was not declared', async () => {
    function Bad() {
      useSetting('missing');
      return null;
    }
    history.replaceState(null, '', '/');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(
      <Shell app={app} settings={SETTINGS} renderError={() => <p>caught</p>}>
        <Bad />
      </Shell>,
    );
    expect(container.textContent).toContain('caught');
    errors.mockRestore();
  });
});

describe('accounts are opt-in', () => {
  it('shows the Account section only with signIn, after Install and before About', async () => {
    await mount(<Shell app={app} signIn />);
    const body = $('main')?.textContent ?? '';
    expect(body).toContain('Sign in with GitHub');
    expect(body.indexOf('Appearance')).toBeLessThan(body.indexOf('Account'));
    expect(body.indexOf('Account')).toBeLessThan(body.indexOf('About'));
  });

  it.each([false, true])(
    'Install shows the steps in a browser tab, not once installed (standalone=%s) (#904)',
    async (standalone) => {
      vi.spyOn(window, 'matchMedia').mockImplementation(
        (query) =>
          ({
            matches: standalone && query === '(display-mode: standalone)',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }) as unknown as MediaQueryList,
      );
      try {
        await mount(<Shell app={app} />);
        const install = $('#install');
        const text = install?.textContent ?? '';
        const data = install?.querySelector('a[href="https://freeappstore.online/your-data"]');
        expect(data?.getAttribute('target')).toBe('_blank');
        expect(
          install?.querySelector('a[href="https://freeappstore.online/install"]') !== null,
        ).toBe(!standalone);
        expect(text.includes('Installed on this device.')).toBe(standalone);
        // happy-dom is a desktop browser with no install prompt: it shows the steps.
        expect(text.includes('Install page as app')).toBe(!standalone);
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it('redirects /profile to /settings and keeps returnTo', async () => {
    history.replaceState(null, '', '/profile?returnTo=%2Fnotes');
    await mount(<Shell app={app} />);
    expect(location.pathname).toBe('/settings');
    expect(location.search).toBe('?returnTo=%2Fnotes');
    expect($('main h1')?.textContent).toBe('Settings');
  });

  it('SignInPrompt links to Settings → Account and hides when signed in', async () => {
    history.replaceState(null, '', '/notes');
    await mount(<SignInPrompt app={app} action="report this app" />);
    expect(container.textContent).toContain('Sign in to report this app');
    expect($('a')?.getAttribute('href')).toBe('/settings?returnTo=%2Fnotes#account');
    const signedIn = {
      ...app,
      auth: { ...app.auth, user: { id: 'gh:1', login: 'a', avatarUrl: null, dateOfBirth: null } },
    } as unknown as FreeAppStore;
    await mount(<SignInPrompt app={signedIn} />);
    expect(container.textContent).toBe('');
  });
});
