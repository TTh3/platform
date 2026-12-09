import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRuntimeHandlers,
  RUNTIME_HTTP_TIMEOUT_MS,
  RUNTIME_RESPONSE_BYTES,
  type RuntimeContext,
  registerRuntimeTools,
  runtimePermissions,
} from "./runtime.js";
import { MCP_SCOPES, parseScopes } from "./safety.js";

const target = { app_id: "pantry", session_id: "12345678-1234-1234-1234-123456789abc" };
const base: RuntimeContext = { apiBase: "https://api.test", token: "session-secret", scopes: ["app_read"] };
const body = (result: { content: { text: string }[] }) => result.content[0]?.text ?? "";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("runtime scope isolation", () => {
  it("advertises separate app scopes, but never grants them by default or via publishing scopes", () => {
    expect(MCP_SCOPES).toEqual(expect.arrayContaining(["app_read", "app_write", "app_destructive"]));
    for (const scopes of [undefined, null, [], ["read", "write", "runtime", "destructive"], ["openid"]]) {
      expect(runtimePermissions({ ...base, scopes })).toEqual([]);
      expect(parseScopes(scopes)).not.toContain("app_read");
    }
  });

  it("requires explicit read plus write for destructive app access", () => {
    expect(runtimePermissions({ ...base, scopes: ["app_write", "app_destructive"] })).toEqual([]);
    expect(runtimePermissions({ ...base, scopes: ["app_read", "app_destructive"] })).toEqual(["app_read"]);
    expect(runtimePermissions({ ...base, scopes: ["app_read", "app_write", "app_destructive"] })).toEqual([
      "app_read",
      "app_write",
      "app_destructive",
    ]);
    expect(runtimePermissions({ ...base, readOnly: true, scopes: ["app_read", "app_write", "app_destructive"] })).toEqual(["app_read"]);
  });

  it("refuses missing scope, missing sign-in and disabled access without dispatch or audit writes", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const context of [
      { ...base, scopes: ["read"] },
      { ...base, token: undefined },
      { ...base, disabled: true },
    ]) {
      const handlers = createRuntimeHandlers(() => context);
      expect((await handlers.listOpenApps()).isError).toBe(true);
      expect((await handlers.appTools(target)).isError).toBe(true);
      expect((await handlers.appCall({ ...target, tool: "add" })).isError).toBe(true);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("hosted runtime dispatch", () => {
  it("discovers exact sessions and tools using only the current account session", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ sessions: [] }));
    vi.stubGlobal("fetch", fetcher);
    let context: RuntimeContext = base;
    const handlers = createRuntimeHandlers(() => context);
    await expect(handlers.listOpenApps()).resolves.toEqual({ content: [{ type: "text", text: '{"sessions":[]}' }] });
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.test/v1/runtime/apps");
    context = { ...base, token: "replacement-session" };
    await handlers.appTools(target);
    const [url, init] = fetcher.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.test/v1/runtime/tools");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(target);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer replacement-session");
    expect(init.redirect).toBe("error");
  });

  it("derives grants server-side and preserves the exact device target and local result", async () => {
    const fetcher = vi.fn(async () => Response.json({ result: { quantity: 2 } }));
    vi.stubGlobal("fetch", fetcher);
    const handlers = createRuntimeHandlers(() => ({ ...base, scopes: ["app_read", "app_write", "app_destructive"] }));
    const result = await handlers.appCall({ ...target, tool: "set_quantity", args: { quantity: 2 } });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(body(result))).toEqual({ result: { quantity: 2 } });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.test/v1/runtime/call");
    expect(JSON.parse(String(init.body))).toEqual({
      ...target,
      tool: "set_quantity",
      args: { quantity: 2 },
      permissions: ["app_read", "app_write", "app_destructive"],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("strips mutation permission in read-only mode and reports the backend's actual-tool denial", async () => {
    const fetcher = vi.fn(async () => Response.json({ error: "missing_app_write", outcome: "not_executed" }, { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    const handlers = createRuntimeHandlers(() => ({ ...base, scopes: ["app_read", "app_write"], readOnly: true }));
    const result = await handlers.appCall({ ...target, tool: "add" });
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).permissions).toEqual(["app_read"]);
    expect(result.isError).toBe(true);
    expect(body(result)).toContain("No app operation was executed");
  });

  it("rejects oversized UTF-8 arguments before dispatch", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const result = await createRuntimeHandlers(() => base).appCall({ ...target, tool: "add", args: { content: "🥛".repeat(2048) } });
    expect(result.isError).toBe(true);
    expect(body(result)).toContain("8 KiB");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not retry or log content on a transport error after possible dispatch", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    const fetcher = vi.fn(async () => {
      throw new Error("network failure containing private arguments");
    });
    vi.stubGlobal("fetch", fetcher);
    const result = await createRuntimeHandlers(() => base).appCall({ ...target, tool: "add", args: { secret: "private arguments" } });
    expect(result.isError).toBe(true);
    expect(body(result)).toContain("outcome is unknown");
    expect(body(result)).not.toContain("private arguments");
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it.each([undefined, "unknown"])("treats an error without confirmed non-execution (%s) honestly", async (outcome) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "session_disconnected", outcome }, { status: 504 })),
    );
    const result = await createRuntimeHandlers(() => base).appCall({ ...target, tool: "add" });
    expect(body(result)).toContain("outcome is unknown");
    expect(body(result)).toContain("do not automatically repeat");
  });

  it("enforces a bounded response read and never mistakes a lost oversized result for no execution", async () => {
    const canceled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(RUNTIME_RESPONSE_BYTES + 1));
      },
      cancel: canceled,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream)),
    );
    const result = await createRuntimeHandlers(() => base).appCall({ ...target, tool: "add" });
    expect(result.isError).toBe(true);
    expect(body(result)).toContain("outcome is unknown");
    expect(canceled).toHaveBeenCalledTimes(1);
  });

  it("aborts the complete request deadline and clears timers on success", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
      ),
    );
    const pending = createRuntimeHandlers(() => base).appCall({ ...target, tool: "add" });
    await vi.advanceTimersByTimeAsync(RUNTIME_HTTP_TIMEOUT_MS);
    expect(body(await pending)).toContain("outcome is unknown");
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ result: null })),
    );
    await createRuntimeHandlers(() => base).appCall({ ...target, tool: "read" });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("MCP runtime registration", () => {
  it("requires explicit session targeting and conservative directory hints", () => {
    const tools = new Map<
      string,
      { annotations: Record<string, boolean>; inputSchema: Record<string, { safeParse(value: unknown): { success: boolean } }> }
    >();
    const server = {
      registerTool(name: string, options: never) {
        tools.set(name, options);
      },
    } as unknown as McpServer;
    registerRuntimeTools(server, () => base);
    expect([...tools.keys()]).toEqual(["list_open_apps", "app_tools", "app_call"]);
    expect(tools.get("app_call")?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    const schema = tools.get("app_call")?.inputSchema;
    expect(schema?.session_id?.safeParse(undefined).success).toBe(false);
    expect(schema?.session_id?.safeParse(target.session_id).success).toBe(true);
    expect(schema?.app_id?.safeParse("../other").success).toBe(false);
  });
});
