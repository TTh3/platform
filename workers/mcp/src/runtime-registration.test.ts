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

afterEach(() => {
  registered.clear();
  vi.unstubAllGlobals();
});

describe("production runtime tool wiring", () => {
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
