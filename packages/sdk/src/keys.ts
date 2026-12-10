import { authedFetch, type SessionAuth } from './authed-fetch.js';

/**
 * User API Key management. Keys are stored encrypted on the platform and
 * injected server-side when apps call `fas.proxy.fetch()`. Apps never see
 * the plaintext key.
 *
 * Key management happens on a platform-hosted page, not in the app UI.
 * Apps use `fas.keys.manage()` to redirect users there.
 */
export class Keys {
  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: SessionAuth,
  ) {}

  /**
   * Open the platform's key management page. If a provider is specified,
   * that provider's card will be highlighted on the page.
   *
   * The user manages their keys on the platform page and is redirected
   * back to the app when done.
   *
   * @param provider - Optional provider to highlight (e.g. 'openai')
   */
  manage(provider?: string): void {
    window.location.href = this.manageUrl(provider);
  }

  /** Platform key/consent URL for a native link, including a draft-preserving new tab.
   * Use target="_blank" rel="noopener noreferrer" when keeping this app open.
   * Opening the page or saving a key never grants app access; the user must explicitly allow it.
   */
  manageUrl(provider?: string): string {
    const params = new URLSearchParams();
    params.set('app', this.appId);
    params.set('return', window.location.href);
    if (provider) params.set('provider', provider);
    return `${this.apiBase}/v1/keys?${params}`;
  }

  /**
   * Connect a provider through OAuth (e.g. `'proagentstore'`) for this app, then
   * come back to the current page with `?fas_connect=<provider>&fas_connect_result=
   * connected|denied|error`. The token stays on the platform; calls go through
   * `fas.proxy.fetch`. Throws when the provider is unknown or not configured yet.
   */
  async connect(provider: string): Promise<void> {
    const params = new URLSearchParams({ app: this.appId, return: window.location.href });
    const res = await authedFetch(
      this.auth,
      `${this.apiBase}/v1/keys/${encodeURIComponent(provider)}/connect?${params}`,
      { headers: { Accept: 'application/json' } },
    );
    const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || !data.url) throw new Error(data.error ?? `Could not connect ${provider}.`);
    window.location.href = data.url;
  }

  /**
   * Disconnect a provider connected with `connect`: revokes it at the provider
   * and deletes the grant for this app.
   */
  async disconnect(provider: string): Promise<void> {
    const res = await authedFetch(
      this.auth,
      `${this.apiBase}/v1/keys/${encodeURIComponent(provider)}/connect?app=${encodeURIComponent(this.appId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) throw new Error(`Could not disconnect ${provider}.`);
  }

  /**
   * Check which providers the current user has keys configured for.
   * Useful for showing "configure your API key" prompts in the app.
   * Returns `[]` when signed out or when the check fails.
   */
  async status(): Promise<
    Array<{
      provider: string;
      granted?: boolean;
      label?: string | null;
      createdAt?: number;
      lastUsedAt?: number | null;
    }>
  > {
    const requestToken = this.auth.token;
    const res = await authedFetch(this.auth, `${this.apiBase}/v1/keys/status`, {
      headers: { Accept: 'application/json' },
    }).catch(() => null);
    if (!res?.ok || this.auth.token !== requestToken) return [];
    const data = (await res.json()) as {
      keys: Array<{
        provider: string;
        granted?: boolean;
        label?: string | null;
        createdAt?: number;
        lastUsedAt?: number | null;
      }>;
    };
    return this.auth.token === requestToken ? data.keys : [];
  }

  /**
   * Check whether a provider is usable here (configured and granted to this app).
   * Older backend responses without granted remain compatible.
   */
  async has(provider: string): Promise<boolean> {
    const keys = await this.status();
    return keys.some((k) => k.provider === provider && k.granted !== false);
  }
}
