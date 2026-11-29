import { describe, expect, it } from "vitest";
import { redirectWithIssuer, withOauthDiscovery } from "./oauth-discovery.js";

/**
 * What a client receives from discovery (#876, #877). The inner handler is
 * the library's document; the wrapper is the only part this server adds.
 */

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function serve(handler: (request: Request) => Response | Promise<Response>) {
  return withOauthDiscovery({
    fetch(request) {
      return handler(request);
    },
  });
}

const ctx = {} as ExecutionContext;
const ORIGIN = "https://mcp.freeappstore.online";

describe("OAuth discovery documents a client receives", () => {
  it("names the origin protected resource after the /mcp endpoint (#876)", async () => {
    const wrapped = serve(() =>
      jsonResponse(
        {
          resource: ORIGIN,
          authorization_servers: [ORIGIN],
          scopes_supported: ["read", "write", "runtime", "destructive"],
          bearer_methods_supported: ["header"],
        },
        { "Access-Control-Allow-Origin": "*" },
      ),
    );
    const res = await wrapped.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource`), {}, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    await expect(res.json()).resolves.toEqual({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
      scopes_supported: ["read", "write", "runtime", "destructive"],
      bearer_methods_supported: ["header"],
    });
  });

  it("leaves a path-specific protected resource as the library built it (#876)", async () => {
    const pinned = {
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
    };
    const wrapped = serve(() => jsonResponse(pinned));
    const res = await wrapped.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`), {}, ctx);
    await expect(res.json()).resolves.toEqual(pinned);
  });

  it("advertises a public client and iss support, and keeps the other metadata (#877)", async () => {
    const wrapped = serve(() =>
      jsonResponse({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/authorize`,
        token_endpoint: `${ORIGIN}/token`,
        registration_endpoint: `${ORIGIN}/register`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
      }),
    );
    const res = await wrapped.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`), {}, ctx);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.issuer).toBe(ORIGIN);
    expect(body.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(body.token_endpoint).toBe(`${ORIGIN}/token`);
    expect(body.registration_endpoint).toBe(`${ORIGIN}/register`);
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(body.authorization_response_iss_parameter_supported).toBe(true);
    expect(body.client_id_metadata_document_supported).toBe(true);
  });

  it("does not rewrite a failed or non-discovery response", async () => {
    const wrapped = serve((request) => {
      if (new URL(request.url).pathname === "/health") return jsonResponse({ ok: true });
      return new Response("nope", { status: 401 });
    });
    const health = await wrapped.fetch(new Request(`${ORIGIN}/health`), {}, ctx);
    await expect(health.json()).resolves.toEqual({ ok: true });
    const denied = await wrapped.fetch(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`), {}, ctx);
    expect(denied.status).toBe(401);
    await expect(denied.text()).resolves.toBe("nope");
  });
});

describe("authorization redirect issuer", () => {
  it("adds the authorization server origin as iss (#877)", () => {
    expect(redirectWithIssuer("https://client.example/callback?code=provider-code", ORIGIN)).toBe(
      "https://client.example/callback?code=provider-code&iss=https%3A%2F%2Fmcp.freeappstore.online",
    );
  });
});
