import type { Auth } from './auth.js';

/**
 * Browser-side wrapper around the platform's per-app secret-injecting proxy.
 *
 * Pattern:
 *   const fas = initApp({ appId: 'weather' });
 *   const res = await fas.proxy.fetch(
 *     'api.openweathermap.org/data/2.5/weather?q=London',
 *   );
 *
 * The first segment is the upstream host; the rest is path + query. The
 * platform Worker authenticates the call with the user's session token,
 * matches the URL against the app's allowlist, decrypts the developer's
 * stored API key, and forwards the request server-side.
 *
 * The developer's secret never touches the browser.
 */
/**
 * The proxy would have used the signed-in user's own vault key (OpenAI,
 * Anthropic, …) for an app they do not own. Their key is spent only in their
 * own apps for now; per-app consent is tracked in platform#504.
 */
export interface ProxyDiagnostics {
  proxyReceiptId?: string;
  attemptId?: string;
  recordingState?: string;
  status?: number;
}

/** A receipt is correlation evidence, never an idempotency key or authorization. */
export class ProxyRequestError extends Error {
  readonly proxyReceiptId?: string;
  readonly attemptId?: string;
  readonly recordingState?: string;
  readonly status?: number;
  constructor(message: string, diagnostics: ProxyDiagnostics = {}) {
    super(message);
    this.name = 'ProxyRequestError';
    Object.assign(this, diagnostics);
  }
}

export class ProxyNoGrantError extends ProxyRequestError {
  constructor(
    readonly provider: string,
    diagnostics: ProxyDiagnostics = {},
  ) {
    super(
      `This app can't use your ${provider} key: only apps you own may use your keys for now.`,
      diagnostics,
    );
    this.name = 'ProxyNoGrantError';
  }
}

export class ApiProxy {
  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
  ) {}

  /**
   * Fetch via the proxy. Accepts either:
   *   - "host/path?query"  (preferred, matches the SDK's CLI register form)
   *   - a full "https://host/path?query" URL (we strip the scheme)
   */
  async fetch(target: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    const attempt = headers.get('X-FAS-Attempt-Id');
    const diagnostics: ProxyDiagnostics =
      attempt && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(attempt)
        ? { attemptId: attempt.toLowerCase() }
        : {};
    const token = this.auth.token;
    if (!token) {
      throw new ProxyRequestError(
        'proxy.fetch: not signed in. Call fas.auth.signIn() first.',
        diagnostics,
      );
    }
    const url = `${this.apiBase}/v1/apps/${encodeURIComponent(this.appId)}/proxy/${normalizeTarget(target)}`;
    headers.set('Authorization', `Bearer ${token}`);
    let proxyResponse: Response;
    try {
      proxyResponse = await fetch(url, { ...init, headers });
    } catch {
      throw new ProxyRequestError('proxy.fetch: network request failed.', diagnostics);
    }
    const receipt = proxyResponse.headers.get('X-FAS-Request-Id');
    if (receipt && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(receipt))
      diagnostics.proxyReceiptId = receipt;
    const recording = proxyResponse.headers.get('X-FAS-Receipt-State');
    if (
      recording &&
      ['recorded', 'quota_limited', 'unavailable', 'unattributed'].includes(recording)
    )
      diagnostics.recordingState = recording;
    diagnostics.status = proxyResponse.status;
    if (proxyResponse.status === 401) {
      this.auth.handleUnauthorized(token);
      throw new ProxyRequestError('proxy.fetch: request was unauthorized.', diagnostics);
    }
    if (proxyResponse.status === 403) {
      const body = (await proxyResponse
        .clone()
        .json()
        .catch(() => null)) as { error?: unknown; provider?: unknown } | null;
      if (body?.error === 'no_grant')
        throw new ProxyNoGrantError(String(body.provider ?? ''), diagnostics);
    }
    return proxyResponse;
  }
}

/**
 * Strip a leading scheme (`https://`, `http://`) so callers can paste either
 * form and get the same result. Throws on schemes other than http(s) — the
 * proxy only ever forwards over https upstream and we want a loud error
 * rather than a silent rewrite.
 *
 * Scheme detection is case-insensitive: `HTTPS://api.example.com/x` should
 * normalize the same as `https://api.example.com/x`.
 */
export function normalizeTarget(target: string): string {
  const schemeMatch = target.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme === 'http' || scheme === 'https') {
      return target.slice(schemeMatch[0].length);
    }
    throw new Error('proxy.fetch: only http(s) targets are supported');
  }
  // Already in "host/path" form.
  return target.replace(/^\/+/, '');
}
