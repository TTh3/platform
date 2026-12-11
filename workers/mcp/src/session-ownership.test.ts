import { afterEach, describe, expect, it, vi } from "vitest";
import { legacySessionPrefix, sessionPrefix } from "./lib.js";
import { readAgentSession, SESSION_READ_TIMEOUT_MS } from "./session-ownership.js";

const sessionId = "12345678-1234-4123-8123-123456789abc";
const context = {
  apiBase: "https://api.test",
  agentBase: "https://agent.test",
  userId: "gh:owned-session-test",
  token: "private-fixture-token",
};
const binding = (fetcher: ReturnType<typeof vi.fn>) => ({ fetch: fetcher }) as unknown as Fetcher;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("browser session authorization before agent routing (#979)", () => {
  it.each(["status", "history", "diagnostics"] as const)(
    "verifies ownership before the read-only %s request with service bindings",
    async (endpoint) => {
      const seen: string[] = [];
      const api = vi.fn(async (url: string, init: RequestInit) => {
        seen.push(url);
        expect(init.method).toBe("GET");
        expect(init.redirect).toBe("manual");
        expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${context.token}`);
        return Response.json({ session: { id: sessionId, messages: [{ content: "saved private body" }] } });
      });
      const agent = vi.fn(async (_url: string, init: RequestInit) => {
        expect(seen).toEqual([`${context.apiBase}/v1/agent/sessions/${sessionId}`]);
        expect(init.method).toBe("GET");
        expect(init.redirect).toBe("manual");
        expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${context.token}`);
        return Response.json({ devStatus: { state: "working" }, messages: [] });
      });
      const publicFetch = vi.fn();
      vi.stubGlobal("fetch", publicFetch);
      const result = await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, endpoint);
      expect(result.error).toBeUndefined();
      expect(await result.response!.json()).toEqual({ devStatus: { state: "working" }, messages: [] });
      expect(agent.mock.calls[0]?.[0]).toBe(`${context.agentBase}/session/${sessionId}/${endpoint}`);
      expect(publicFetch).not.toHaveBeenCalled();
    },
  );

  it.each(["other owner", "missing record"])("does not touch an agent for %s (same user-scoped null response)", async () => {
    const api = vi.fn(async () => Response.json({ session: null }));
    const agent = vi.fn();
    const result = await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "history");
    expect(result.error).toContain("No saved session is available to this account");
    expect(agent).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 500, 302])("fails closed on ownership HTTP %s and never falls back from its binding", async (status) => {
    const api = vi.fn(async () => new Response("private backend error", { status }));
    const agent = vi.fn();
    const publicFetch = vi.fn();
    vi.stubGlobal("fetch", publicFetch);
    const result = await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "status");
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain("private backend error");
    expect(result.error).not.toContain(context.token);
    if (status === 401) expect(result.error).toContain("authenticate");
    if (status === 500 || status === 302) expect(result.error).toContain("Could not verify");
    expect(agent).not.toHaveBeenCalled();
    expect(publicFetch).not.toHaveBeenCalled();
  });

  it.each([{}, { session: { id: "another-session" } }, { session: "bad" }])("rejects invalid ownership payload %j", async (payload) => {
    const api = vi.fn(async () => Response.json(payload));
    const agent = vi.fn();
    expect(
      (await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "status")).error,
    ).toContain("Could not verify");
    expect(agent).not.toHaveBeenCalled();
  });

  it("sanitizes network failures and refuses to route to the agent", async () => {
    const api = vi.fn(async () => {
      throw new Error(`Bearer ${context.token}`);
    });
    const agent = vi.fn();
    const result = await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "status");
    expect(result.error).toContain("Could not verify");
    expect(result.error).not.toContain(context.token);
    expect(agent).not.toHaveBeenCalled();
  });

  it("uses configured public URLs only when bindings are absent", async () => {
    const fetcher = vi.fn(async (url: string) =>
      url.includes("/v1/") ? Response.json({ session: { id: sessionId } }) : Response.json({ messages: [] }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect((await readAgentSession(context, sessionId, "history")).error).toBeUndefined();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${context.apiBase}/v1/agent/sessions/${sessionId}`,
      `${context.agentBase}/session/${sessionId}/history`,
    ]);
  });

  it("preserves hashed and legacy MCP sessions without requiring Console metadata", async () => {
    const api = vi.fn();
    const agent = vi.fn(async () => Response.json({ messages: [] }));
    for (const prefix of [await sessionPrefix(context.userId), legacySessionPrefix(context.userId)]) {
      expect(
        (await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, `${prefix}session`, "history"))
          .error,
      ).toBeUndefined();
    }
    expect(api).not.toHaveBeenCalled();
    expect(agent).toHaveBeenCalledTimes(2);
  });

  it.each(["", "../session", "a/b", "%2e%2e", "a?b", "a#b", "a\nb", "x".repeat(129)])(
    "rejects malformed or oversized ids before any fetch: %j",
    async (id) => {
      const api = vi.fn();
      const agent = vi.fn();
      expect(
        (await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, id, "status")).error,
      ).toContain("Invalid session id");
      expect(api).not.toHaveBeenCalled();
      expect(agent).not.toHaveBeenCalled();
    },
  );

  it("aborts ownership verification at the deadline before touching the agent", async () => {
    vi.useFakeTimers();
    const api = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init.signal!.aborted) reject(new Error("timeout"));
          else init.signal!.addEventListener("abort", () => reject(new Error("timeout")));
        }),
    );
    const agent = vi.fn();
    const pending = readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "status");
    await vi.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS);
    expect((await pending).error).toContain("Could not verify");
    expect(agent).not.toHaveBeenCalled();
  });

  it("bounds agent reads and retains downstream authorization checks", async () => {
    const api = vi.fn(async () => Response.json({ session: { id: sessionId } }));
    const agent = vi.fn(async (_url: string, _init: RequestInit) => new Response("private refusal", { status: 403 }));
    expect(
      (await readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "status")).error,
    ).toContain("refused access");
    vi.useFakeTimers();
    agent.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init.signal!.aborted) reject(new Error("timeout"));
          else init.signal!.addEventListener("abort", () => reject(new Error("timeout")));
        }),
    );
    const pending = readAgentSession({ ...context, apiService: binding(api), agentService: binding(agent) }, sessionId, "status");
    await vi.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS);
    expect((await pending).error).toContain("response limits");
  });
});
