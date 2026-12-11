/**
 * The interactive OAuth login (#44, #61). A callback is accepted only when the
 * nonce, the state and the browser-bound flow cookie all line up, and the
 * session is redeemed server-to-server with the PKCE verifier. These tests drive
 * the real Hono app with fake bindings: a Map-backed KV, a recording
 * OAUTH_PROVIDER, a stubbed FAS backend (code exchange and /v1/auth/me).
 */

import type { AuthRequest, CompleteAuthorizationOptions } from "@cloudflare/workers-oauth-provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthHandler } from "./auth-handler.js";
import { withOriginCheck } from "./origin.js";
import { s256Challenge, sha256Hex } from "./pkce.js";

const HTTPS = "https://mcp.test";
const API_BASE = "https://api.test";
const SESSION = "fas-session-token";

const AUTH_REQUEST: AuthRequest = {
  responseType: "code",
  clientId: "client-123",
  redirectUri: "https://client.example/callback",
  scope: [],
  state: "client-state",
  codeChallenge: "client-challenge",
  codeChallengeMethod: "S256",
};

// ── fakes ───────────────────────────────────────────────────────

function fakeKv() {
  const store = new Map<string, string>();
  const ttls = new Map<string, number | undefined>();
  const kv = {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string, opts?: { expirationTtl?: number }) {
      store.set(key, value);
      ttls.set(key, opts?.expirationTtl);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
  return { kv: kv as unknown as KVNamespace, store, ttls };
}

function makeEnv(overrides: { parseThrows?: boolean; clientName?: string; authRequest?: AuthRequest; apiService?: Fetcher } = {}) {
  const { kv, store, ttls } = fakeKv();
  const authRequest = overrides.authRequest ?? AUTH_REQUEST;
  const completeAuthorization = vi.fn(async (_opts: CompleteAuthorizationOptions) => ({
    redirectTo: `${authRequest.redirectUri}?code=provider-code`,
  }));
  const parseAuthRequest = vi.fn(async () => {
    if (overrides.parseThrows) throw new Error("Invalid code_challenge_method");
    return authRequest;
  });
  const lookupClient = vi.fn(async (clientId: string) => ({
    clientId,
    redirectUris: [authRequest.redirectUri],
    clientName: overrides.clientName ?? "Claude",
    tokenEndpointAuthMethod: "none",
  }));
  const env = {
    OAUTH_KV: kv,
    API_BASE,
    API_SERVICE: overrides.apiService,
    OAUTH_PROVIDER: { parseAuthRequest, completeAuthorization, lookupClient },
  };
  return { env, store, ttls, completeAuthorization, parseAuthRequest };
}

const ME_OK = () => Response.json({ id: "gh:2824906", aud: "console", login: "serge" });

/** Stub the FAS backend: the code exchange and /v1/auth/me. Records every call. */
function stubExchange(respond: () => Response | Promise<Response>, me: () => Response | Promise<Response> = ME_OK) {
  const calls: { url: string; body: { code?: string; code_verifier?: string } }[] = [];
  const meCalls: { url: string; authorization: string | null }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/v1/auth/me")) {
      meCalls.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
      return me();
    }
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return respond();
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, meCalls, fetchMock };
}

// ── flow helpers ────────────────────────────────────────────────

interface Flow {
  /** The callback URL FAS would send the browser back to (nonce + state, no code yet). */
  callback: URL;
  nonce: string;
  state: string;
  /** `name=value` exactly as the browser would send it back. */
  cookie: string;
  setCookie: string;
  login: URL;
}

async function startFlow(env: ReturnType<typeof makeEnv>["env"], base = HTTPS): Promise<Flow> {
  const res = await AuthHandler.request(`${base}/authorize?response_type=code&client_id=client-123`, {}, env);
  expect(res.status).toBe(302);
  const login = new URL(res.headers.get("Location") ?? "");
  const callback = new URL(login.searchParams.get("return_to") ?? "");
  const setCookie = res.headers.get("Set-Cookie") ?? "";
  return {
    callback,
    nonce: callback.searchParams.get("nonce") ?? "",
    state: callback.searchParams.get("state") ?? "",
    cookie: setCookie.split(";")[0],
    setCookie,
    login,
  };
}

function callbackUrl(flow: Flow, params: Record<string, string | null> = {}): string {
  const url = new URL(flow.callback);
  url.searchParams.set("code", "one-time-code");
  for (const [k, v] of Object.entries(params)) {
    if (v === null) url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  return url.toString();
}

function callback(env: ReturnType<typeof makeEnv>["env"], url: string, cookie?: string) {
  return AuthHandler.request(url, cookie ? { headers: { Cookie: cookie } } : {}, env);
}

/** The user's answer on the consent page: a form POST back to /callback. */
function decide(env: ReturnType<typeof makeEnv>["env"], flow: Flow, decision: string, cookie?: string, nonce = flow.nonce) {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  if (cookie) headers.Cookie = cookie;
  const url = new URL("/callback", flow.callback).toString();
  return AuthHandler.request(url, { method: "POST", headers, body: new URLSearchParams({ nonce, decision }).toString() }, env);
}

/** GET the callback (consent page) and Allow it, as a browser would. */
async function signIn(env: ReturnType<typeof makeEnv>["env"], flow: Flow, cookie = flow.cookie) {
  const page = await callback(env, callbackUrl(flow), cookie);
  expect(page.status).toBe(200);
  return decide(env, flow, "allow", cookie);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── /callback ───────────────────────────────────────────────────

describe("GET /callback", () => {
  const token = SESSION;

  it("answers 502 with a retry hint, not a bare 500, when FreeAppStore is unreachable", async () => {
    const { env, completeAuthorization } = makeEnv();
    const flow = await startFlow(env);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    const res = await callback(env, callbackUrl(flow), flow.cookie);
    expect(res.status).toBe(502);
    expect(await res.text()).toMatch(/try connecting again/);
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("accepts a matching nonce, state and cookie, redeems with the PKCE verifier, and completes authorization on Allow", async () => {
    const { env, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);

    const res = await signIn(env, flow);

    expect(res.status).toBe(302);
    const granted = new URL(res.headers.get("Location") ?? "");
    expect(`${granted.origin}${granted.pathname}`).toBe("https://client.example/callback");
    expect(granted.searchParams.get("code")).toBe("provider-code");
    expect(granted.searchParams.get("iss")).toBe(new URL(flow.callback).origin);
    // The flow cookie is cleared on the way out.
    const cleared = res.headers.get("Set-Cookie") ?? "";
    expect(cleared.startsWith(`${flow.cookie.split("=")[0]}=;`)).toBe(true);
    expect(cleared).toContain("Max-Age=0");

    // Redeemed server-to-server with the verifier whose challenge went to FAS.
    expect(exchange.calls).toHaveLength(1);
    expect(exchange.calls[0].url).toBe(`${API_BASE}/v1/auth/session/exchange`);
    expect(exchange.calls[0].body.code).toBe("one-time-code");
    const verifier = exchange.calls[0].body.code_verifier ?? "";
    expect(await s256Challenge(verifier)).toBe(flow.login.searchParams.get("code_challenge"));

    expect(completeAuthorization).toHaveBeenCalledTimes(1);
    const opts = completeAuthorization.mock.calls[0][0];
    expect(opts.request).toEqual(AUTH_REQUEST);
    // The provider's ids are colon-delimited, so the uid is passed colon-free;
    // the real uid rides in props.
    expect(opts.userId).toBe("gh_2824906");
    expect(opts.props).toMatchObject({ userId: "gh:2824906", token });
    expect(opts.props.scopes).toEqual(opts.scope);
    expect(opts.props.clientId).toBe(AUTH_REQUEST.clientId);
    expect(opts.props.authorizationId).toMatch(/^[a-f0-9-]{36}$/);
  });

  it("allows a hosted DCR browser Origin when it matches the pending registered redirect", async () => {
    const hostedRequest: AuthRequest = { ...AUTH_REQUEST, redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect" };
    const { env, completeAuthorization } = makeEnv({ authRequest: hostedRequest });
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    await callback(env, callbackUrl(flow), flow.cookie);
    await env.OAUTH_KV.put(`client:${hostedRequest.clientId}`, JSON.stringify({ redirectUris: [hostedRequest.redirectUri] }));

    const url = new URL("/callback", flow.callback).toString();
    const request = new Request(url, {
      method: "POST",
      headers: {
        Origin: "https://chatgpt.com",
        Cookie: flow.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ nonce: flow.nonce, decision: "allow" }),
    });
    const res = await withOriginCheck((req) => AuthHandler.fetch(req, env))(request, env, {} as ExecutionContext);

    expect(res.status).toBe(302);
    const destination = new URL(res.headers.get("Location") ?? "");
    expect(destination.origin + destination.pathname).toBe(hostedRequest.redirectUri);
    expect(destination.searchParams.get("code")).toBe("provider-code");
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
  });

  it("rejects a callback with no flow cookie, before redeeming anything", async () => {
    const { env, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);

    const res = await callback(env, callbackUrl(flow));

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("different browser");
    expect(exchange.fetchMock).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("rejects a flow cookie carrying another browser's secret", async () => {
    const { env, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);
    const name = flow.cookie.split("=")[0];

    const res = await callback(env, callbackUrl(flow), `${name}=attacker-secret`);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("different browser");
    expect(exchange.fetchMock).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("rejects a cookie that belongs to a different pending flow", async () => {
    const { env, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flowA = await startFlow(env);
    const flowB = await startFlow(env);
    expect(flowA.nonce).not.toBe(flowB.nonce);

    // Flow A's callback, presenting only flow B's (valid) cookie.
    const res = await callback(env, callbackUrl(flowA), flowB.cookie);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("different browser");
    expect(exchange.fetchMock).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("accepts each of two concurrent flows with its own cookie", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: token }));
    const flowA = await startFlow(env);
    const flowB = await startFlow(env);
    const both = `${flowA.cookie}; ${flowB.cookie}`;

    expect((await signIn(env, flowB, both)).status).toBe(302);
    expect((await signIn(env, flowA, both)).status).toBe(302);
    expect(completeAuthorization).toHaveBeenCalledTimes(2);
    const ids = completeAuthorization.mock.calls.map(([opts]) => opts.props.authorizationId);
    expect(new Set(ids).size).toBe(2);
  });

  it("rejects a state that does not match the recorded flow", async () => {
    const { env, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);

    const res = await callback(env, callbackUrl(flow, { state: "forged-state" }), flow.cookie);

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("state mismatch");
    expect(exchange.fetchMock).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("rejects a replayed callback: the nonce is single-use", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);
    const url = callbackUrl(flow);

    expect((await callback(env, url, flow.cookie)).status).toBe(200);
    const replay = await callback(env, url, flow.cookie);

    expect(replay.status).toBe(400);
    expect(await replay.text()).toBe("invalid or expired nonce");
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("burns the nonce even when a later check fails, so a corrected retry cannot reuse it", async () => {
    const { env, store, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);
    expect(store.has(`authreq:${flow.nonce}`)).toBe(true);

    const bad = await callback(env, callbackUrl(flow, { state: "forged-state" }), flow.cookie);
    expect(bad.status).toBe(400);
    expect(store.has(`authreq:${flow.nonce}`)).toBe(false);

    const retry = await callback(env, callbackUrl(flow), flow.cookie);
    expect(retry.status).toBe(400);
    expect(await retry.text()).toBe("invalid or expired nonce");
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("refuses a session delivered in the callback URL (the pre-#44 contract)", async () => {
    const { env, store, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);

    const res = await callback(env, callbackUrl(flow, { fas_session: token }), flow.cookie);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("no longer accepted");
    // Refused before the flow is even looked up.
    expect(store.has(`authreq:${flow.nonce}`)).toBe(true);
    expect(exchange.fetchMock).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it.each(["nonce", "state", "code"])("rejects a callback missing %s", async (param) => {
    const { env, completeAuthorization } = makeEnv();
    const exchange = stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);

    const res = await callback(env, callbackUrl(flow, { [param]: null }), flow.cookie);

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("missing nonce, state or code");
    expect(exchange.fetchMock).not.toHaveBeenCalled();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("rejects an unknown or expired nonce", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: token }));
    const flow = await startFlow(env);

    const res = await callback(env, callbackUrl(flow, { nonce: crypto.randomUUID() }), flow.cookie);

    expect(res.status).toBe(400);
    expect(await res.text()).toBe("invalid or expired nonce");
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  describe("when redeeming or verifying the session fails", () => {
    it.each([
      ["FAS rejects the code", () => new Response("bad code", { status: 400 })],
      ["FAS answers 200 without a session", () => Response.json({})],
      ["FAS answers 200 with a non-JSON body", () => new Response("not json", { status: 200 })],
    ])("rejects when %s", async (_label, respond) => {
      const { env, completeAuthorization } = makeEnv();
      stubExchange(respond);
      const flow = await startFlow(env);

      const res = await callback(env, callbackUrl(flow), flow.cookie);

      expect(res.status).toBe(400);
      expect(await res.text()).toContain("could not redeem the sign-in code");
      expect(completeAuthorization).not.toHaveBeenCalled();
    });

    it("rejects a session the backend refuses (bad signature, expired, revoked)", async () => {
      const { env, completeAuthorization } = makeEnv();
      stubExchange(
        () => Response.json({ fas_session: token }),
        () => Response.json({ error: "invalid or expired session" }, { status: 401 }),
      );
      const flow = await startFlow(env);

      const res = await callback(env, callbackUrl(flow), flow.cookie);

      expect(res.status).toBe(400);
      expect(await res.text()).toBe("invalid session");
      expect(completeAuthorization).not.toHaveBeenCalled();
    });

    it.each([
      ["an app-scoped session", { aud: "chess" }],
      ["a cross-store session", { aud: "cross-store" }],
      ["a pre-#495 session with no audience", { aud: undefined }],
    ])("rejects %s: this worker needs aud=console (#495)", async (_label, claims) => {
      const { env, completeAuthorization } = makeEnv();
      stubExchange(
        () => Response.json({ fas_session: token }),
        () => Response.json({ id: "gh:2824906", ...claims }),
      );
      const flow = await startFlow(env);

      const res = await callback(env, callbackUrl(flow), flow.cookie);

      expect(res.status).toBe(400);
      expect(await res.text()).toBe("invalid session");
      expect(completeAuthorization).not.toHaveBeenCalled();
    });

    it("verifies through GET /v1/auth/me with the redeemed session", async () => {
      const { env } = makeEnv();
      const backend = stubExchange(() => Response.json({ fas_session: token }));
      const flow = await startFlow(env);

      await callback(env, callbackUrl(flow), flow.cookie);

      expect(backend.meCalls).toEqual([{ url: `${API_BASE}/v1/auth/me`, authorization: `Bearer ${token}` }]);
    });
  });

  describe("flow cookie naming follows the scheme", () => {
    it("uses a __Host- cookie with Secure over https", async () => {
      const { env } = makeEnv();
      const flow = await startFlow(env, HTTPS);

      expect(flow.cookie.startsWith(`__Host-fas_mcp_flow_${flow.nonce}=`)).toBe(true);
      expect(flow.setCookie).toContain("Secure");
      expect(flow.setCookie).toContain("HttpOnly");
      expect(flow.setCookie).toContain("SameSite=Lax");
      expect(flow.setCookie).toContain("Path=/");
      expect(flow.setCookie).toContain("Max-Age=600");
    });

    it("uses the bare name without Secure over http, and the flow still completes (wrangler dev)", async () => {
      const { env, completeAuthorization } = makeEnv();
      stubExchange(() => Response.json({ fas_session: token }));
      const flow = await startFlow(env, "http://localhost:8787");

      expect(flow.cookie.startsWith(`fas_mcp_flow_${flow.nonce}=`)).toBe(true);
      expect(flow.setCookie).not.toContain("Secure");

      const res = await signIn(env, flow);
      expect(res.status).toBe(302);
      expect(res.headers.get("Set-Cookie")).not.toContain("Secure");
      expect(completeAuthorization).toHaveBeenCalledTimes(1);
    });

    it("does not accept the http cookie name on an https callback", async () => {
      const { env, completeAuthorization } = makeEnv();
      stubExchange(() => Response.json({ fas_session: token }));
      const flow = await startFlow(env, HTTPS);
      const value = flow.cookie.slice(flow.cookie.indexOf("=") + 1);

      const res = await callback(env, callbackUrl(flow), `fas_mcp_flow_${flow.nonce}=${value}`);

      expect(res.status).toBe(400);
      expect(completeAuthorization).not.toHaveBeenCalled();
    });
  });
});

// ── consent (#738) ──────────────────────────────────────────────

describe("consent step", () => {
  it("redeems PKCE and verifies identity through the optional backend service binding", async () => {
    const publicFetch = vi.fn();
    vi.stubGlobal("fetch", publicFetch);
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const service = {
      async fetch(input: string, init?: RequestInit) {
        expect(this).toBe(service);
        requests.push({ url: input, init });
        if (input.endsWith("/v1/auth/session/exchange")) return Response.json({ fas_session: SESSION });
        if (input.endsWith("/v1/auth/me")) return ME_OK();
        return new Response(null, { status: 404 });
      },
    };
    const { env, completeAuthorization } = makeEnv({ apiService: service as unknown as Fetcher });
    const flow = await startFlow(env);
    expect((await signIn(env, flow)).status).toBe(302);
    expect(requests.map((r) => r.url)).toEqual([`${API_BASE}/v1/auth/session/exchange`, `${API_BASE}/v1/auth/me`]);
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({ code: "one-time-code", code_verifier: expect.any(String) });
    expect(new Headers(requests[1]?.init?.headers).get("Authorization")).toBe(`Bearer ${SESSION}`);
    expect(requests.every((r) => r.init?.redirect === "manual")).toBe(true);
    expect(completeAuthorization.mock.calls[0]?.[0]?.props?.token).toBe(SESSION);
    expect(publicFetch).not.toHaveBeenCalled();
  });

  it.each([
    { scopes: ["read"], notice: "Live app access was not requested." },
    { scopes: ["app_write"], notice: "Live app access was not requested." },
    { scopes: ["app_read"], notice: "Live app access is read-only." },
  ])("explains missing live access without expanding requested scopes: $scopes", async ({ scopes, notice }) => {
    const { env, completeAuthorization } = makeEnv({ authRequest: { ...AUTH_REQUEST, scope: scopes } });
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    const page = await callback(env, callbackUrl(flow), flow.cookie);
    const html = await page.text();
    expect(html).toContain(notice);
    expect(html).toContain("https://freeappstore.online/connect-ai#permissions");
    expect(completeAuthorization).not.toHaveBeenCalled();
    // Even forged form scope fields cannot broaden the pending client request.
    const response = await AuthHandler.request(
      `${HTTPS}/callback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: flow.cookie },
        body: new URLSearchParams({ nonce: flow.nonce, decision: "allow", scope: "app_read app_write" }).toString(),
      },
      env,
    );
    expect(response.status).toBe(302);
    const grant = completeAuthorization.mock.calls[0]?.[0];
    expect(grant?.scope).toEqual(scopes);
    expect(grant?.props?.scopes).toEqual(scopes);
  });

  it("shows and grants explicit live app scopes independently of publishing permissions", async () => {
    const { env, parseAuthRequest, completeAuthorization } = makeEnv();
    const scopes = ["app_read", "app_write", "app_destructive"];
    parseAuthRequest.mockResolvedValue({ ...AUTH_REQUEST, scope: scopes });
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    const page = await callback(env, callbackUrl(flow), flow.cookie);
    const html = await page.text();
    expect(html).toContain("Discover your activated phone/browser app sessions");
    expect(html).toContain("results are sent to this AI client");
    expect(html).toContain("Change data in your activated phone/browser app sessions");
    expect(html).toContain("Run destructive tools in your activated phone/browser app sessions");
    expect(html).toContain("Live app access requested.");
    expect(html).not.toContain("Live app access was not requested.");
    expect(html).not.toContain("Create apps and change the code of apps you own");
    expect(completeAuthorization).not.toHaveBeenCalled();
    expect((await decide(env, flow, "allow", flow.cookie)).status).toBe(302);
    const grant = completeAuthorization.mock.calls[0]?.[0];
    expect(grant?.scope).toEqual(scopes);
    expect(grant?.props?.scopes).toEqual(scopes);
    // Another session or device of the same client keeps its own grant.
    expect(grant?.revokeExistingGrants).toBe(false);
  });

  it("grants nothing on GET /callback: it shows who is asking, for which account and what", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);

    const res = await callback(env, callbackUrl(flow), flow.cookie);

    expect(res.status).toBe(200);
    expect(completeAuthorization).not.toHaveBeenCalled();
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    // Allow's redirect back to the client must not be blocked by form-action.
    expect(res.headers.get("Content-Security-Policy")).toContain("form-action 'self' https://client.example;");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    const html = await res.text();
    expect(html).toContain("Allow Claude to use your FreeAppStore account?");
    expect(html).toContain("<strong>serge</strong>");
    expect(html).toContain("<strong>client.example</strong>");
    expect(html).toContain("Create apps and change the code of apps you own");
    expect(html).toContain(`name="nonce" value="${flow.nonce}"`);
    // The page itself doesn't leak the session.
    expect(html).not.toContain(SESSION);
  });

  it("escapes the client name, which whoever registered the client chooses", async () => {
    const { env } = makeEnv({ clientName: '<img src=x onerror="alert(1)">' });
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);

    const html = await (await callback(env, callbackUrl(flow), flow.cookie)).text();

    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("Deny sends the client access_denied with its state and issues no grant", async () => {
    const { env, store, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    await callback(env, callbackUrl(flow), flow.cookie);

    const res = await decide(env, flow, "deny", flow.cookie);

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("Location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(AUTH_REQUEST.redirectUri);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe(AUTH_REQUEST.state);
    expect(location.searchParams.get("iss")).toBe(new URL(flow.callback).origin);
    expect(res.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(completeAuthorization).not.toHaveBeenCalled();
    expect(store.has(`consent:${flow.nonce}`)).toBe(false);
  });

  it("refuses an Allow without this browser's flow cookie (a cross-site form POST carries none)", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    await callback(env, callbackUrl(flow), flow.cookie);

    const res = await decide(env, flow, "allow");

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("different browser");
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("refuses an Allow carrying another browser's secret", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    await callback(env, callbackUrl(flow), flow.cookie);

    const res = await decide(env, flow, "allow", `${flow.cookie.split("=")[0]}=attacker-secret`);

    expect(res.status).toBe(400);
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("is single-use: a second Allow for the same sign-in is refused", async () => {
    const { env, completeAuthorization } = makeEnv();
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);

    expect((await signIn(env, flow)).status).toBe(302);
    const again = await decide(env, flow, "allow", flow.cookie);

    expect(again.status).toBe(400);
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
  });

  it("refuses an Allow for a sign-in that never reached the consent page", async () => {
    const { env, completeAuthorization } = makeEnv();
    const flow = await startFlow(env);

    const res = await decide(env, flow, "allow", flow.cookie);

    expect(res.status).toBe(400);
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("parks the verified grant only for the flow's lifetime", async () => {
    const { env, ttls } = makeEnv();
    stubExchange(() => Response.json({ fas_session: SESSION }));
    const flow = await startFlow(env);
    await callback(env, callbackUrl(flow), flow.cookie);

    expect(ttls.get(`consent:${flow.nonce}`)).toBe(600);
  });
});

// ── /authorize ──────────────────────────────────────────────────

describe("GET /authorize", () => {
  it("sends the user to FAS login in code mode with an S256 challenge, and records the flow", async () => {
    const { env, store, ttls } = makeEnv();
    const flow = await startFlow(env);

    expect(`${flow.login.origin}${flow.login.pathname}`).toBe(`${API_BASE}/v1/auth/github/start`);
    expect(flow.login.searchParams.get("response_mode")).toBe("code");
    expect(flow.login.searchParams.get("code_challenge_method")).toBe("S256");
    expect(flow.login.searchParams.get("app_id")).toBe("mcp");
    expect(`${flow.callback.origin}${flow.callback.pathname}`).toBe(`${HTTPS}/callback`);

    const key = `authreq:${flow.nonce}`;
    expect(ttls.get(key)).toBe(600);
    const pending = JSON.parse(store.get(key) ?? "{}");
    expect(pending.req).toEqual(AUTH_REQUEST);
    expect(pending.state).toBe(flow.state);
    // The challenge sent to FAS is derived from the verifier kept server-side.
    expect(await s256Challenge(pending.codeVerifier)).toBe(flow.login.searchParams.get("code_challenge"));
    // Only the hash of the browser secret is stored, never the secret itself.
    const secret = flow.cookie.slice(flow.cookie.indexOf("=") + 1);
    expect(pending.browserHash).toBe(await sha256Hex(secret));
    expect(store.get(key)).not.toContain(secret);
  });

  it("answers 400, not 500, when the provider rejects the OAuth request", async () => {
    const { env, store } = makeEnv({ parseThrows: true });

    const res = await AuthHandler.request(`${HTTPS}/authorize?code_challenge_method=plain`, {}, env);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Invalid request");
    expect(store.size).toBe(0);
  });
});

// ── catch-all (#24) ─────────────────────────────────────────────

describe("catch-all for unmatched paths", () => {
  it.each([
    ["GET / as an SSE client", "/", { headers: { Accept: "text/event-stream" } }],
    ["POST / with a JSON-RPC body", "/", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}' }],
    ["an SSE request on any other path", "/not-mcp", { headers: { Accept: "text/event-stream" } }],
  ])("answers %s with a JSON-RPC 405 pointing at /mcp", async (_label, path, init) => {
    const { env } = makeEnv();

    const res = await AuthHandler.request(`${HTTPS}${path}`, init, env);

    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
    const body = (await res.json()) as { jsonrpc: string; error: { message: string } };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.message).toContain(`${HTTPS}/mcp`);
  });

  it.each([
    ["OPTIONS (CORS preflight)", { method: "OPTIONS", headers: { Accept: "text/event-stream" } }],
    ["HEAD", { method: "HEAD", headers: { Accept: "text/event-stream" } }],
    ["a plain GET", {}],
  ])("lets %s fall through instead of 405ing", async (_label, init) => {
    const { env } = makeEnv();

    const res = await AuthHandler.request(`${HTTPS}/`, init, env);

    expect(res.status).not.toBe(405);
  });
});
