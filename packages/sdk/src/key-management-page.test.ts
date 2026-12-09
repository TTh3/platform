// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderKeysPage } from '../../backend/src/routes/keys-page.js';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.innerHTML = '';
});

async function page(source = 'none', grantBody?: () => Promise<void>) {
  history.replaceState(null, '', '/v1/keys?app=chordbook&provider=anthropic');
  localStorage.setItem('fas:session', JSON.stringify({ token: 'A' }));
  const permissions = new Map([
    ['Bearer A', source === 'owner' || source === 'grant'],
    ['Bearer B', false],
  ]);
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/auth/me'))
      return Response.json({
        id: 'google:bob',
        login:
          new Headers(init.headers).get('Authorization') === 'Bearer A' ? 'Bobby' : 'Other account',
        aud: 'console',
      });
    if (url.endsWith('/keys/providers'))
      return Response.json({ providers: [{ id: 'anthropic', name: 'Anthropic' }] });
    const currentBearer = new Headers(init.headers).get('Authorization') ?? '';
    const granted = permissions.get(currentBearer) ?? false;
    if (url.includes('/keys/status'))
      return Response.json({
        app: { id: 'chordbook' },
        keys: [
          {
            provider: 'anthropic',
            createdAt: 1000,
            granted,
            grantSource:
              source === 'owner' && currentBearer === 'Bearer A'
                ? 'owner'
                : granted
                  ? 'grant'
                  : 'none',
            consentEligible: true,
          },
        ],
      });
    if (url.includes('/grants/')) {
      const allowed = init.method === 'POST';
      permissions.set(currentBearer, allowed);
      const data = { ok: true, removed: !allowed, granted: allowed };
      const res = Response.json(data);
      if (grantBody)
        Object.defineProperty(res, 'json', {
          value: async () => {
            await grantBody();
            return data;
          },
        });
      return res;
    }
    if (url.endsWith('/keys/anthropic')) return Response.json({ ok: true });
    if (url.endsWith('/auth/providers')) return Response.json({ apple: true });
    throw new Error('Unexpected test request');
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  );
  const html = renderKeysPage({
    returnUrl: 'https://chordbook.freeappstore.online/',
    provider: 'anthropic',
    appId: 'chordbook',
    nonce: 'test',
  });
  document.body.innerHTML = html;
  const script = document.querySelector('script')!.textContent!;
  // Execute the actual hosted first-party script in a DOM fixture, without opening a browser.
  new Function('window', 'document', 'localStorage', 'fetch', 'history', 'crypto', script)(
    window,
    document,
    localStorage,
    fetchMock,
    history,
    crypto,
  );
  await vi.waitFor(() =>
    expect(document.getElementById('keys-list')!.innerHTML).toContain('Anthropic'),
  );
  return {
    fetchMock,
    calls: (method: string) =>
      fetchMock.mock.calls.filter(
        ([url, init]) => url.includes('/grants/') && init?.method === method,
      ),
  };
}

describe('hosted user-key consent', () => {
  it('shows identity, app and charging disclosure, grants only on explicit click, and supports revocation', async () => {
    const p = await page();
    expect(document.getElementById('account')!.textContent).toContain('Bobby');
    expect(document.getElementById('consent-intro')!.textContent).toContain('chordbook');
    expect(document.getElementById('consent-intro')!.textContent).toContain(
      'incur provider charges',
    );
    expect(p.calls('POST')).toHaveLength(0);
    (document.querySelector('[data-action="allowAccess"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(p.calls('POST')).toHaveLength(1));
    expect(JSON.parse(p.calls('POST')[0]![1]!.body as string)).toEqual({
      confirm: 'allow_user_key',
    });
    await vi.waitFor(() =>
      expect(document.querySelector('[data-action="revokeAccess"]')).not.toBeNull(),
    );
    (document.querySelector('[data-action="revokeAccess"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(p.calls('DELETE')).toHaveLength(1));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('not a request already sent'));
  });

  it('saving a key never auto-consents', async () => {
    const p = await page();
    (document.getElementById('input-anthropic') as HTMLInputElement).value = 'synthetic-key';
    await (window as unknown as { saveKey(id: string): Promise<void> }).saveKey('anthropic');
    await vi.waitFor(() =>
      expect(
        p.fetchMock.mock.calls.some(
          ([url, init]) => url.endsWith('/keys/anthropic') && init?.method === 'PUT',
        ),
      ).toBe(true),
    );
    expect(p.calls('POST')).toHaveLength(0);
  });

  it('owner access never offers a misleading revoke', async () => {
    await page('owner');
    expect(document.getElementById('keys-list')!.textContent).toContain('As the app owner');
    expect(document.querySelector('[data-action="revokeAccess"]')).toBeNull();
    expect(document.querySelector('[data-action="allowAccess"]')).toBeNull();
  });

  it('requires a renewed identity review after account switching and offers matching sign-in methods', async () => {
    const p = await page();
    localStorage.setItem('fas:session', JSON.stringify({ token: 'B' }));
    (document.querySelector('[data-action="allowAccess"]') as HTMLButtonElement).click();
    await vi.waitFor(() =>
      expect(document.getElementById('account')!.textContent).toContain('Other account'),
    );
    expect(p.calls('POST')).toHaveLength(0);
    const switcher = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === 'Switch account',
    )!;
    switcher.click();
    await vi.waitFor(() =>
      expect(document.querySelector('a[href*="/auth/google/start"]')).not.toBeNull(),
    );
    expect(document.querySelector('a[href*="/auth/github/start"]')).not.toBeNull();
    await vi.waitFor(() =>
      expect(document.querySelector('a[href*="/auth/apple/start"]')).not.toBeNull(),
    );
    expect(document.querySelector('input[type="email"]')).not.toBeNull();
    expect(document.getElementById('keys-list')!.classList.contains('hidden')).toBe(true);
  });
  it('does not show an old-account success when sign-in changes during the grant response body', async () => {
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let bodyStarted = false;
    const p = await page('none', async () => {
      bodyStarted = true;
      await delayed;
    });
    (document.querySelector('[data-action="allowAccess"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(bodyStarted).toBe(true));
    localStorage.setItem('fas:session', JSON.stringify({ token: 'B' }));
    release();
    await vi.waitFor(() =>
      expect(document.getElementById('account')!.textContent).toContain('Other account'),
    );
    expect(document.getElementById('status')!.textContent).not.toContain('App access allowed');
    expect(document.getElementById('status')!.textContent).toContain('Your account changed');
    expect(document.querySelector('[data-action="revokeAccess"]')).toBeNull();
    expect(document.querySelector('[data-action="allowAccess"]')).not.toBeNull();
    expect(p.calls('POST')).toHaveLength(1);
  });
});
