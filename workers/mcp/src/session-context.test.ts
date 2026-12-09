import { describe, expect, it, vi } from "vitest";
import { type SessionAuthorization, withSessionContext } from "./session-context.js";

const internalId = "a".repeat(64);
const props: SessionAuthorization = {
  userId: "gh:1",
  token: "test-server-session-not-a-real-credential",
  scopes: ["read", "app_read", "app_write"],
  authorizationId: "test-authorization-a",
  clientId: "test-client-a",
  readOnly: false,
  tokenScopeVersion: 1,
};
const ctx = (context: SessionAuthorization = props) => ({ props: context }) as unknown as ExecutionContext;
const incoming = (method = "POST", session?: string, url = "https://mcp.test/mcp") =>
  new Request(url, { method, ...(session === undefined ? {} : { headers: { "mcp-session-id": session } }) });

function harness() {
  const calls: Array<{ method: string; session: string | null }> = [];
  const handler = withSessionContext({
    async fetch(request: Request) {
      calls.push({ method: request.method, session: request.headers.get("mcp-session-id") });
      return new Response("result", { headers: { "mcp-session-id": internalId, "Content-Type": "text/plain" } });
    },
  });
  return { calls, handler };
}

describe("MCP authorization-bound transport sessions", () => {
  it.each(["POST", "GET", "DELETE"])("rejects legacy or invalid effective-scope versions before %s dispatch", async (method) => {
    const { handler, calls } = harness();
    const session = (await handler.fetch(incoming(), {}, ctx())).headers.get("mcp-session-id")!;
    for (const version of [undefined, null, 0, 2, "1", Number.NaN]) {
      const legacy = { ...props, tokenScopeVersion: version } as SessionAuthorization;
      for (const id of [undefined, session]) {
        const response = await handler.fetch(incoming(method, id), {}, ctx(legacy));
        expect(response.status).toBe(401);
        expect(response.headers.get("WWW-Authenticate")).toBe(
          'Bearer error="invalid_token", resource_metadata="https://mcp.test/.well-known/oauth-protected-resource/mcp"',
        );
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(await response.text()).toContain("Refresh or reconnect");
      }
    }
    expect(calls).toHaveLength(1);
  });

  it("wraps every outgoing session header and unwraps only for the same verified context", async () => {
    const { handler, calls } = harness();
    const initialized = await handler.fetch(incoming(), {}, ctx());
    const session = initialized.headers.get("mcp-session-id")!;
    expect(session).toMatch(/^fas1\.[a-f0-9]{64}\.[A-Za-z0-9_-]{43}$/);
    expect(session).not.toContain(props.token);
    expect(session).not.toContain(props.userId);
    expect(await initialized.text()).toBe("result");
    for (const method of ["POST", "GET", "DELETE"]) {
      const response = await handler.fetch(incoming(method, session), {}, ctx());
      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBe(session);
    }
    expect(calls).toEqual([
      { method: "POST", session: null },
      ...["POST", "GET", "DELETE"].map((method) => ({ method, session: internalId })),
    ]);
  });

  it.each(["POST", "GET", "DELETE"])("rejects other authorization contexts before %s dispatch", async (method) => {
    const { handler, calls } = harness();
    const session = (await handler.fetch(incoming(), {}, ctx())).headers.get("mcp-session-id")!;
    const others: SessionAuthorization[] = [
      { ...props, userId: "gh:2" },
      { ...props, token: "another-server-session" },
      { ...props, authorizationId: "another-authorization" },
      { ...props, clientId: "another-client" },
      { ...props, scopes: ["read"] },
      { ...props, scopes: [] },
      { ...props, readOnly: true },
    ];
    for (const other of others) {
      const denied = await handler.fetch(incoming(method, session), {}, ctx(other));
      expect(denied.status).toBe(403);
      expect(denied.headers.has("WWW-Authenticate")).toBe(false);
      expect(await denied.text()).not.toContain(props.token);
    }
    expect(calls).toHaveLength(1);
  });

  it("canonicalizes scope order and duplicates without accepting a scope downgrade", async () => {
    const { handler, calls } = harness();
    const session = (await handler.fetch(incoming(), {}, ctx())).headers.get("mcp-session-id")!;
    const equivalent = { ...props, scopes: ["app_write", "read", "app_read", "read"] };
    expect((await handler.fetch(incoming("POST", session), {}, ctx(equivalent))).status).toBe(200);
    expect((await handler.fetch(incoming("POST", session), {}, ctx({ ...props, scopes: [] }))).status).toBe(403);
    expect(calls).toHaveLength(2);
  });

  it("rejects raw, malformed and changed session envelopes without namespace access", async () => {
    const { handler, calls } = harness();
    const session = (await handler.fetch(incoming(), {}, ctx())).headers.get("mcp-session-id")!;
    const [version, id, signature] = session.split(".");
    const changedSignature = `${signature![0] === "A" ? "B" : "A"}${signature!.slice(1)}`;
    for (const candidate of [
      internalId,
      "",
      "fas1.bad.bad",
      `${version}.${"b".repeat(64)}.${signature}`,
      `${version}.${id}.${changedSignature}`,
      `${session}.extra`,
    ]) {
      expect((await handler.fetch(incoming("POST", candidate), {}, ctx())).status).toBe(403);
    }
    expect(calls).toHaveLength(1);
  });

  it("does not offer query-addressed sessions, legacy SSE paths or other endpoint aliases", async () => {
    const { handler, calls } = harness();
    for (const path of ["/mcp?sessionId=unbound", "/mcp?session_id=unbound", "/mcp?anything=unbound", "/mcp/message", "/mcp/sse", "/sse"]) {
      expect((await handler.fetch(incoming("GET", undefined, `https://mcp.test${path}`), {}, ctx())).status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it("does not persist content or expose credentials and handles missing contexts closed", async () => {
    const { handler, calls } = harness();
    const env = { OAUTH_KV: { put: vi.fn() }, storage: { put: vi.fn() } };
    const denied = await handler.fetch(incoming(), env, {} as ExecutionContext);
    expect(denied.status).toBe(401);
    expect(calls).toHaveLength(0);
    await handler.fetch(incoming(), env, ctx());
    expect(env.OAUTH_KV.put).not.toHaveBeenCalled();
    expect(env.storage.put).not.toHaveBeenCalled();
  });

  it("refuses invalid server session identifiers instead of leaking an unbound header", async () => {
    const cancel = vi.fn();
    const handler = withSessionContext({
      fetch: async () => new Response(new ReadableStream({ cancel }), { headers: { "mcp-session-id": "unexpected-id" } }),
    });
    const response = await handler.fetch(incoming(), {}, ctx());
    expect(response.status).toBe(502);
    expect(response.headers.has("mcp-session-id")).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("derives the same authorization binding after a new wrapper instance/cold start", async () => {
    const first = harness();
    const session = (await first.handler.fetch(incoming(), {}, ctx())).headers.get("mcp-session-id")!;
    const cold = harness();
    const response = await cold.handler.fetch(incoming("POST", session), {}, ctx({ ...props }));
    expect(response.status).toBe(200);
    expect(cold.calls).toEqual([{ method: "POST", session: internalId }]);
  });
});
