import { afterEach, describe, expect, it, vi } from "vitest";

const registered = vi.hoisted(() => new Map<string, (input: any) => Promise<any>>());
vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, _config: unknown, callback: (input: any) => Promise<any>) {
      registered.set(name, callback);
    }
  },
}));
vi.mock("agents/mcp", () => ({
  McpAgent: class {
    env: any;
    props: any;
    static serve() {
      return {};
    }
  },
}));
vi.mock("@cloudflare/workers-oauth-provider", () => ({ default: class {} }));
vi.mock("./auth-handler.js", () => ({ AuthHandler: {} }));

import { FasMcpAgent } from "./index.js";
import { sessionPrefix } from "./lib.js";

afterEach(() => {
  registered.clear();
  vi.unstubAllGlobals();
});

describe("production runtime tool wiring", () => {
  async function withScopes(scopes: string[]) {
    const userId = "gh:private-scope-test";
    const agent = new FasMcpAgent({} as DurableObjectState, {} as never);
    Object.assign(agent, {
      env: { API_BASE: "https://api.test", AGENT_BASE: "https://agent.test", GITHUB_ORG: "scope-test", RUNTIME_ENABLED: "1" },
      props: { userId, token: "scope-test-session", scopes },
    });
    await agent.init();
    return { sessionId: `${await sessionPrefix(userId)}session` };
  }

  it.each([["app_read"], [], ["write"]])("does not send private account reads to backend APIs for scopes %j", async (...granted) => {
    const { sessionId } = await withScopes(granted);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const [name, input] of [
      ["list_apps", {}],
      ["app_logs", { app_id: "pantry" }],
      ["agent_status", { session_id: sessionId }],
      ["agent_activity", { session_id: sessionId }],
      ["agent_diagnostics", { session_id: sessionId }],
      ["mcp_audit_log", {}],
    ] as const) {
      const response = await registered.get(name)!(input);
      expect(response.isError).toBe(true);
      expect(response.content[0].text).toContain('scope "read"');
    }
    expect(fetcher).not.toHaveBeenCalled();
    const publicReference = await registered.get("sdk_reference")!({ feature: "forms" });
    expect(publicReference.isError).not.toBe(true);
    expect(publicReference.content[0].text).toContain("EditItemButton");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("permits explicitly authorized account reads while retaining the backend session identity", async () => {
    const { sessionId } = await withScopes(["read"]);
    const seen: string[] = [];
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      seen.push(input);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer scope-test-session");
      if (input.endsWith("/v1/apps/mine")) return Response.json({ apps: [] });
      if (input.includes("/logs?")) return Response.json({ logs: [] });
      if (input.endsWith("/status")) return Response.json({ appId: "pantry", devStatus: { state: "idle" } });
      if (input.endsWith("/history")) return Response.json({ messages: [{ role: "user", content: "authorized build conversation" }] });
      return Response.json({ error: "unexpected_route" }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetcher);
    for (const [name, input] of [
      ["list_apps", {}],
      ["app_logs", { app_id: "pantry" }],
      ["agent_status", { session_id: sessionId }],
      ["agent_activity", { session_id: sessionId }],
    ] as const)
      expect((await registered.get(name)!(input)).isError).not.toBe(true);
    expect(seen).toHaveLength(4);
    expect(seen.every((url) => url.startsWith("https://api.test/") || url.startsWith("https://agent.test/"))).toBe(true);
  });

  it("lets runtime-only grants follow owned build progress but not read history or account metadata", async () => {
    const { sessionId } = await withScopes(["runtime"]);
    const fetcher = vi.fn(async (input: string) =>
      input.includes("/v1/agent/sessions/")
        ? Response.json({ session: null })
        : Response.json({ appId: "pantry", devStatus: { state: "working" } }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect((await registered.get("agent_status")!({ session_id: sessionId })).isError).not.toBe(true);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://agent.test/session/${sessionId}/status`);
    for (const [name, input] of [
      ["list_apps", {}],
      ["app_logs", { app_id: "pantry" }],
      ["agent_activity", { session_id: sessionId }],
    ] as const)
      expect((await registered.get(name)!(input)).isError).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await registered.get("agent_status")!({ session_id: "another-account-session" })).content[0].text).toContain(
      "No saved session is available to this account",
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("reads owned browser sessions through the registered tools and returns tool errors when verification fails", async () => {
    await withScopes(["read"]);
    const sessionId = "12345678-1234-4123-8123-123456789abc";
    let owned = true;
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("/v1/agent/sessions/")) return Response.json({ session: owned ? { id: sessionId } : null });
      if (url.endsWith("/status")) return Response.json({ devStatus: { state: "working" }, fileCount: 8 });
      if (url.endsWith("/history")) return Response.json({ messages: [{ role: "user", content: "inspect my browser build" }] });
      throw new Error("unexpected route");
    });
    vi.stubGlobal("fetch", fetcher);
    const status = await registered.get("agent_status")!({ session_id: sessionId });
    expect(status.isError).not.toBe(true);
    expect(status.content[0].text).toContain("Status: working");
    expect(status.content[0].text).toContain("Files: 8");
    const activity = await registered.get("agent_activity")!({ session_id: sessionId });
    expect(activity.isError).not.toBe(true);
    expect(activity.content[0].text).toContain("inspect my browser build");
    owned = false;
    for (const name of ["agent_status", "agent_activity"]) {
      const result = await registered.get(name)!({ session_id: sessionId });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("No saved session is available to this account");
    }
    expect(fetcher.mock.calls.filter(([url]) => url.includes("https://agent.test/"))).toHaveLength(2);
  });

  it("exposes read-only actionable diagnostics through the new tool and existing status", async () => {
    const { sessionId } = await withScopes(["read"]);
    const diagnostics = {
      version: 1,
      turn: { phase: "main", loopIndex: 3 },
      steps: {
        items: [
          {
            name: "run_compliance_check",
            phase: "failed",
            checks: [{ name: "Brand fonts", status: "fail", remediation: "Include Manrope and Fraunces." }],
          },
        ],
      },
      preview: { revision: "a".repeat(64), errors: [] },
    };
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      return Response.json(url.endsWith("/diagnostics") ? diagnostics : { devStatus: { state: "working" }, diagnostics });
    });
    vi.stubGlobal("fetch", fetcher);
    const standalone = await registered.get("agent_diagnostics")!({ session_id: sessionId });
    expect(standalone.isError).not.toBe(true);
    expect(standalone.structuredContent.diagnostics).toEqual(diagnostics);
    const status = await registered.get("agent_status")!({ session_id: sessionId });
    expect(status.content[0].text).toContain("Check failed: Brand fonts");
    expect(status.content[0].text).toContain("Include Manrope and Fraunces");
    expect(status.structuredContent.diagnostics).toEqual(diagnostics);
    await withScopes(["runtime"]);
    const restricted = await registered.get("agent_status")!({ session_id: sessionId });
    expect(restricted.structuredContent).toBeUndefined();
    expect(restricted.content[0].text).not.toContain("Brand fonts");
    expect((await registered.get("agent_diagnostics")!({ session_id: sessionId })).isError).toBe(true);
  });

  it("wires source patching in production init and refuses missing permissions before fetch", async () => {
    await withScopes(["read"]);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const patch = registered.get("agent_patch_files");
    expect(patch).toBeTypeOf("function");
    const result = await patch!({
      session_id: "12345678-1234-4123-8123-123456789abc",
      expected_revision: "a".repeat(64),
      files: { "web/src/App.tsx": "source" },
    });
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("persists initial authentication metadata once and avoids identical cold-start rewrites", async () => {
    let saved: unknown;
    const storage = {
      get: vi.fn(async () => saved),
      put: vi.fn(async (_key: string, value: unknown) => {
        saved = value;
      }),
    };
    const first = { ctx: { storage }, props: undefined };
    const context = { userId: "test-account", token: "test-session", scopes: ["app_read"] };
    await FasMcpAgent.prototype.updateProps.call(first as never, context);
    expect(storage.put).toHaveBeenCalledTimes(1);
    const cold = { ctx: { storage }, props: undefined };
    await FasMcpAgent.prototype.updateProps.call(cold as never, { ...context });
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(cold.props).toEqual(context);
    await FasMcpAgent.prototype.updateProps.call(cold as never, { ...context, scopes: [] });
    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(cold.props).toEqual({ ...context, scopes: [] });
  });

  it("disables persistent MCP response replay and per-message storage cleanup, even while SSE delivery is interrupted", async () => {
    const storage = { put: vi.fn(), get: vi.fn(), delete: vi.fn(), list: vi.fn() };
    const prototype = FasMcpAgent.prototype as unknown as {
      getEventStore(): unknown;
      deleteStreamRequestIds(id: string): Promise<void>;
      getStreamForRequestId(id: string | number): Promise<unknown>;
    };
    expect(prototype.getEventStore.call({ ctx: { storage } })).toBeUndefined();
    await prototype.deleteStreamRequestIds.call({ ctx: { storage } }, "stream");
    expect(await prototype.getStreamForRequestId.call({ ctx: { storage } }, 123)).toBeUndefined();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(storage.list).not.toHaveBeenCalled();
  });

  it("uses current grant, feature enablement and read-only state without per-message KV writes", async () => {
    const put = vi.fn();
    const agent = new FasMcpAgent({} as DurableObjectState, {} as never);
    const env = { API_BASE: "https://api.test", RUNTIME_ENABLED: "0", MCP_READ_ONLY: "1", OAUTH_KV: { put } };
    const props = { token: "secret", scopes: ["app_read", "app_write", "app_destructive"] };
    Object.assign(agent, { env, props });
    await agent.init();
    const call = registered.get("app_call")!;
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ result: "private-app-result" }));
    vi.stubGlobal("fetch", fetcher);
    const input = { app_id: "pantry", session_id: "12345678-1234-1234-1234-123456789abc", tool: "inspect" };
    expect((await call(input)).isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    env.RUNTIME_ENABLED = "1";
    expect((await call(input)).isError).not.toBe(true);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).permissions).toEqual(["app_read"]);
    expect(put).not.toHaveBeenCalled();
    props.scopes = ["read", "write", "runtime"];
    expect((await call(input)).isError).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
  });
});
