/** Stateless binding between an MCP transport session and its verified OAuth
 * authorization context. Only Streamable HTTP is served at this endpoint.
 */
import { hasCurrentTokenScopeVersion } from "./token-scope-version.js";

export interface SessionAuthorization {
  userId?: string;
  token?: string;
  scopes?: string[] | null;
  readOnly?: boolean;
  authorizationId?: string;
  clientId?: string;
  tokenScopeVersion?: number;
}

type AuthorizedExecutionContext = ExecutionContext & { props?: SessionAuthorization };
type Handler<E> = {
  fetch(request: Request, env: E, ctx: ExecutionContext): Response | Promise<Response>;
};

const DOMAIN = "fas-mcp-session-v1";
const INNER_ID = /^[a-f0-9]{64}$/;
const ENVELOPE = /^fas1\.([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/;

function base64url(value: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function signatureBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(`${value.replace(/-/g, "+").replace(/_/g, "/")}=`), (character) => character.charCodeAt(0));
}

async function contextKey(props?: SessionAuthorization): Promise<CryptoKey | null> {
  if (
    !props ||
    typeof props.userId !== "string" ||
    !props.userId ||
    typeof props.token !== "string" ||
    !props.token ||
    props.token.length > 65536 ||
    (props.readOnly !== undefined && typeof props.readOnly !== "boolean") ||
    (props.authorizationId !== undefined && typeof props.authorizationId !== "string") ||
    (props.clientId !== undefined && typeof props.clientId !== "string") ||
    (props.scopes !== undefined &&
      props.scopes !== null &&
      (!Array.isArray(props.scopes) || props.scopes.some((scope) => typeof scope !== "string")))
  )
    return null;
  // Preserve explicit empty scopes. Missing legacy scopes have the same legacy
  // meaning as null, and never acquire device-data access through this binding.
  const scopes = props.scopes == null ? null : [...new Set(props.scopes)].sort();
  const canonical = JSON.stringify([
    DOMAIN,
    props.userId,
    props.token,
    props.authorizationId ?? null,
    props.clientId ?? null,
    props.tokenScopeVersion,
    props.readOnly === true,
    scopes,
  ]);
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const denied = (message: string, status = 403) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code: -32003, message } }, { status, headers: { "Cache-Control": "no-store" } });

function unauthorized(request: Request, message: string): Response {
  const response = denied(message, 401);
  const metadata = `${new URL(request.url).origin}/.well-known/oauth-protected-resource/mcp`;
  response.headers.set("WWW-Authenticate", `Bearer error="invalid_token", resource_metadata="${metadata}"`);
  return response;
}

/** Protect session headers before the handler can route to a Durable Object.
 * The envelope contains only an opaque session id and a MAC; no credentials,
 * OAuth identity or app content is exposed or saved by this wrapper.
 */
export function withSessionContext<E>(inner: Handler<E>): Handler<E> {
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      // Query-based/legacy SSE session addressing is deliberately unavailable.
      // Keeping the endpoint URL clean also keeps content out of socket URIs.
      if (url.pathname !== "/mcp" || url.search) return denied("Use the Streamable HTTP endpoint /mcp without query parameters.");
      if (request.method === "OPTIONS") return inner.fetch(request, env, ctx);
      const props = (ctx as AuthorizedExecutionContext).props;
      if (!hasCurrentTokenScopeVersion(props))
        return unauthorized(
          request,
          "Refresh or reconnect the FreeAppStore connector to renew its access authorization before continuing.",
        );
      const key = await contextKey(props);
      if (!key) return unauthorized(request, "A verified FreeAppStore authorization context is required.");
      let inbound = request;
      const session = request.headers.get("mcp-session-id");
      if (session !== null) {
        const match = ENVELOPE.exec(session);
        if (
          !match ||
          !(await crypto.subtle.verify("HMAC", key, signatureBytes(match[2]!), new TextEncoder().encode(`${DOMAIN}:${match[1]}`)))
        )
          return denied(
            "This MCP session does not match the current authorization. Initialize a new session. Check app state before retrying any operation.",
          );
        const headers = new Headers(request.headers);
        headers.set("mcp-session-id", match[1]!);
        inbound = new Request(request, { headers });
      }
      const response = await inner.fetch(inbound, env, ctx);
      const internal = response.headers.get("mcp-session-id");
      if (!internal) return response;
      if (!INNER_ID.test(internal)) {
        await response.body?.cancel();
        return denied("The MCP server returned an invalid session. Initialize a new session before continuing.", 502);
      }
      const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${DOMAIN}:${internal}`));
      const headers = new Headers(response.headers);
      headers.set("mcp-session-id", `fas1.${internal}.${base64url(signature)}`);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    },
  };
}
