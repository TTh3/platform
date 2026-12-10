// Browser Origin allowlist (#524). The MCP transport spec requires servers to
// validate Origin (DNS rebinding, cross-site browser calls). The OAuth provider
// reflects any Origin into Access-Control-Allow-Origin; this wrapper refuses
// every request carrying an Origin that is not listed (403).
// Requests with no Origin (native and server-side clients) pass untouched.

type FetchHandler<E> = (request: Request, env: E, ctx: ExecutionContext) => Promise<Response> | Response;

/** First-party sites, Claude's web client, and Muse's browser (#879). */
const ALLOWED_ORIGINS = new Set([
  "https://freeappstore.online",
  "https://console.freeappstore.online",
  "https://claude.ai",
  "https://agent.meta.ai",
  "https://muse.ai",
]);

export function isAllowedBrowserOrigin(origin: string): boolean {
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const url = new URL(origin);
    // Local MCP clients and inspectors, on any port.
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      origin === url.origin
    );
  } catch {
    return false;
  }
}

type ConsentOriginEnv = { OAUTH_KV?: { get(key: string): Promise<string | null> } };

/** A DCR client's redirect is already validated and stored by the OAuth provider.
 * Some hosted clients submit consent with their own browser Origin, so accept
 * that origin only for the single-use pending consent and its exact redirect. */
async function isPendingDcrRedirectOrigin(request: Request, env: unknown, origin: string): Promise<boolean> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/callback") return false;
  const kv = (env as ConsentOriginEnv | null)?.OAUTH_KV;
  if (!kv) return false;
  const body = await request.clone().text();
  if (body.length > 4096) return false;
  const form = new URLSearchParams(body);
  const nonce = form.get("nonce");
  if (!nonce || !/^[0-9a-f-]{36}$/i.test(nonce)) return false;
  const raw = await kv.get(`consent:${nonce}`).catch(() => null);
  if (!raw) return false;
  try {
    const consent = JSON.parse(raw) as { req?: { clientId?: unknown; redirectUri?: unknown } };
    const clientId = consent.req?.clientId;
    const redirectUri = consent.req?.redirectUri;
    // CIMD clients keep URL client IDs and remain subject to the global list.
    if (typeof clientId !== "string" || clientId.startsWith("https://") || typeof redirectUri !== "string") return false;
    const registeredRaw = await kv.get(`client:${clientId}`);
    if (!registeredRaw) return false;
    const registered = JSON.parse(registeredRaw) as { redirectUris?: unknown };
    if (!Array.isArray(registered.redirectUris) || !registered.redirectUris.includes(redirectUri)) return false;
    return new URL(redirectUri).origin === origin;
  } catch {
    return false;
  }
}

export function withOriginCheck<E>(handler: FetchHandler<E>): FetchHandler<E> {
  return async (request, env, ctx) => {
    const origin = request.headers.get("Origin");
    if (origin === null || isAllowedBrowserOrigin(origin)) return handler(request, env, ctx);

    // A disallowed browser origin: refuse outright (preflight or not), so a
    // non-preflighted cross-site POST never reaches the handler. A same-origin
    // request (the MCP host's own pages) is not cross-site.
    if (origin === new URL(request.url).origin || (await isPendingDcrRedirectOrigin(request, env, origin))) {
      return handler(request, env, ctx);
    }
    return new Response(JSON.stringify({ error: "origin_not_allowed" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  };
}
