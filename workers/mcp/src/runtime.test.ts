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
import { MCP_SCOPES, parseScopes, type TextResult } from "./safety.js";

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

  it("requests tool-level OAuth step-up without dispatching or changing the current grant", async () => {
    const context = { ...base, scopes: ["read"] };
    const handlers = createRuntimeHandlers(() => context);
    const result = await handlers.listOpenApps();
    expect(result.isError).toBe(true);
    expect(body(result)).toContain('lacks MCP scope "app_read"');
    expect(body(result)).toContain("Granted scopes: read");
    expect(result._meta?.["mcp/www_authenticate"]).toEqual([
      'Bearer resource_metadata="https://mcp.freeappstore.online/.well-known/oauth-protected-resource/mcp", error="insufficient_scope", error_description="Approve the required live app permissions to continue", scope="read app_read"',
    ]);
    expect(context.scopes).toEqual(["read"]);
    expect(JSON.stringify(result._meta)).not.toContain("session-secret");
    expect((await createRuntimeHandlers(() => ({ ...context, disabled: true })).listOpenApps())._meta).toBeUndefined();
  });
});

describe("hosted runtime dispatch", () => {
  it.each([
    ["app_read", "app_write"],
    ["app_read", "app_write", "app_destructive"],
  ])("requests fresh consent for an actual tool's missing permissions %j before execution", async (...required) => {
    const fetcher = vi.fn(async () =>
      Response.json({ error: "missing_app_runtime_permission", outcome: "not_executed", required_scopes: required }, { status: 403 }),
    );
    vi.stubGlobal("fetch", fetcher);
    const snapshot = { ...base, scopes: ["read", "app_read"] };
    const result = await createRuntimeHandlers(() => snapshot).appCall({ ...target, tool: "add" });
    expect(result.isError).toBe(true);
    expect(result._meta?.["mcp/www_authenticate"]).toEqual([expect.stringContaining(`scope="read ${required.join(" ")}"`)]);
    expect(body(result)).toContain("No app operation was executed");
    expect(snapshot.scopes).toEqual(["read", "app_read"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const restricted = await createRuntimeHandlers(() => ({ ...snapshot, readOnly: true })).appCall({ ...target, tool: "add" });
    expect(restricted._meta).toBeUndefined();
    expect(body(restricted)).toContain("configured as read-only");
  });

  it.each([
    { outcome: "unknown", required_scopes: ["app_read", "app_write"] },
    { required_scopes: ["app_read", "app_write"] },
    { outcome: "not_executed", required_scopes: ["app_read", "write"] },
    { outcome: "not_executed", required_scopes: [] },
    { outcome: "not_executed" },
  ])("does not issue an OAuth retry challenge for uncertain or invalid permission replies %j", async (fields) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "missing_app_runtime_permission", ...fields }, { status: 403 })),
    );
    const result = await createRuntimeHandlers(() => base).appCall({ ...target, tool: "add" });
    expect(result.isError).toBe(true);
    expect(result._meta).toBeUndefined();
  });
  it("uses the backend service binding with its receiver and configured URL, without public fetch", async () => {
    const publicFetch = vi.fn();
    vi.stubGlobal("fetch", publicFetch);
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const service = {
      async fetch(input: string, init?: RequestInit) {
        expect(this).toBe(service);
        seen.push({ url: input, init });
        return Response.json({ result: { quantity: 3 } });
      },
    };
    const result = await createRuntimeHandlers(() => ({ ...base, apiService: service as unknown as Fetcher })).appCall({
      ...target,
      tool: "read",
    });
    expect(result.isError).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://api.test/v1/runtime/call");
    expect(seen[0]?.init?.redirect).toBe("manual");
    expect(new Headers(seen[0]?.init?.headers).get("Authorization")).toBe("Bearer session-secret");
    expect(JSON.parse(String(seen[0]?.init?.body)).session_id).toBe(target.session_id);
    expect(publicFetch).not.toHaveBeenCalled();
  });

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
    expect(init.redirect).toBe("manual");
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

  it.each([301, 302, 303, 307, 308])("does not follow a backend HTTP %s redirect or forward credentials", async (status) => {
    const canceled = vi.fn();
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({ cancel: canceled });
      return new Response(stream, { status, headers: { Location: "https://another-host.test/private-target" } });
    });
    vi.stubGlobal("fetch", fetcher);
    const handlers = createRuntimeHandlers(() => base);
    const discovery = await handlers.listOpenApps();
    expect(discovery.isError).toBe(true);
    expect(body(discovery)).toContain("refused a backend redirect");
    const mutation = await handlers.appCall({ ...target, tool: "add" });
    expect(mutation.isError).toBe(true);
    expect(body(mutation)).toContain("outcome is unknown");
    expect(body(mutation)).not.toContain("No app operation was executed");
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toMatch(/^https:\/\/api\.test\/v1\/runtime\//);
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-secret");
    }
    expect(canceled).toHaveBeenCalledTimes(2);
  });

  it.each(["network", "response_limit", "invalid_json"] as const)("reports only a fixed discovery failure stage (%s)", async (stage) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (stage === "network") throw new Error("sensitive transport details");
        if (stage === "response_limit")
          return new Response("sensitive content", { headers: { "Content-Length": String(RUNTIME_RESPONSE_BYTES + 1) } });
        return new Response("sensitive invalid JSON");
      }),
    );
    const failure = await createRuntimeHandlers(() => base).listOpenApps();
    expect(failure.isError).toBe(true);
    expect(body(failure)).toContain(`(${stage})`);
    expect(body(failure)).not.toContain("sensitive");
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
  it("explicitly requests change consent through a statically scoped tool without any app calls", async () => {
    const callbacks = new Map<string, () => Promise<TextResult>>();
    const server = {
      registerTool(name: string, _options: unknown, callback: () => Promise<TextResult>) {
        callbacks.set(name, callback);
      },
    } as unknown as McpServer;
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    let snapshot: RuntimeContext = { ...base, scopes: ["read", "app_read"] };
    registerRuntimeTools(server, () => snapshot);
    const enable = callbacks.get("request_live_app_changes")!;
    const requested = await enable();
    expect(requested.isError).toBe(true);
    expect(requested._meta?.["mcp/www_authenticate"]).toEqual([expect.stringContaining('scope="read app_read app_write"')]);
    expect(snapshot.scopes).toEqual(["read", "app_read"]);
    expect(JSON.stringify(requested)).not.toContain("app_destructive");
    snapshot = { ...snapshot, scopes: ["read", "app_read", "app_write"] };
    const approved = await enable();
    expect(approved.isError).not.toBe(true);
    expect(JSON.parse(body(approved))).toMatchObject({ can_read_live_apps: true, can_change_live_apps: true });
    snapshot = { ...snapshot, readOnly: true };
    const readOnly = await enable();
    expect(readOnly._meta).toBeUndefined();
    expect(body(readOnly)).toContain("configured as read-only");
    snapshot = { ...snapshot, disabled: true };
    expect((await enable())._meta).toBeUndefined();
    callbacks.clear();
    registerRuntimeTools(server, () => ({ ...snapshot, readOnly: true }));
    expect(callbacks.has("request_live_app_changes")).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("diagnoses the current connection without reading device data or exposing account credentials", async () => {
    type Input = { request_live_access?: "read" | "read_write" };
    const callbacks = new Map<string, (input: Input) => Promise<TextResult>>();
    const server = {
      registerTool(name: string, _options: never, callback: (input: Input) => Promise<TextResult>) {
        callbacks.set(name, callback);
      },
    } as unknown as McpServer;
    let snapshot: RuntimeContext = { ...base, scopes: ["read"] };
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    registerRuntimeTools(server, () => snapshot);
    const check = callbacks.get("connection_permissions")!;
    const diagnose = async () => JSON.parse(body(await check({})));
    const requested = await check({ request_live_access: "read_write" });
    expect(requested._meta?.["mcp/www_authenticate"]).toEqual([expect.stringContaining('scope="read app_read app_write"')]);
    expect(snapshot.scopes).toEqual(["read"]);
    expect(await diagnose()).toMatchObject({
      granted_scopes: ["read"],
      live_app_permissions: [],
      can_read_live_apps: false,
      can_change_live_apps: false,
    });
    snapshot = { ...base, scopes: ["app_read", "app_write"] };
    expect(await diagnose()).toMatchObject({ can_read_live_apps: true, can_change_live_apps: true });
    expect((await check({ request_live_access: "read_write" }))._meta).toBeUndefined();
    snapshot = { ...snapshot, readOnly: true };
    expect((await check({ request_live_access: "read_write" }))._meta).toBeUndefined();
    expect(body(await check({ request_live_access: "read_write" }))).toContain("configured as read-only");
    expect(await diagnose()).toMatchObject({ read_only: true, can_read_live_apps: true, can_change_live_apps: false });
    snapshot = { ...snapshot, disabled: true };
    expect((await check({ request_live_access: "read" }))._meta).toBeUndefined();
    expect(await diagnose()).toMatchObject({ live_access_enabled: false, live_app_permissions: [] });
    snapshot = { ...base, token: undefined };
    const signedOut = await diagnose();
    expect(signedOut).toMatchObject({ signed_in: false, live_app_permissions: [] });
    expect(JSON.stringify(signedOut)).not.toContain("session-secret");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires explicit session targeting and conservative directory hints", () => {
    const tools = new Map<
      string,
      {
        annotations: Record<string, boolean>;
        _meta: Record<string, unknown>;
        inputSchema: Record<string, { safeParse(value: unknown): { success: boolean } }>;
      }
    >();
    const server = {
      registerTool(name: string, options: never) {
        tools.set(name, options);
      },
    } as unknown as McpServer;
    registerRuntimeTools(server, () => base);
    expect([...tools.keys()]).toEqual(["connection_permissions", "request_live_app_changes", "list_open_apps", "app_tools", "app_call"]);
    expect(tools.get("request_live_app_changes")?._meta.securitySchemes).toEqual([{ type: "oauth2", scopes: ["app_read", "app_write"] }]);
    expect(tools.get("request_live_app_changes")?.annotations.readOnlyHint).toBe(true);
    expect(tools.get("request_live_app_changes")?.annotations.destructiveHint).toBe(false);
    for (const name of ["list_open_apps", "app_tools", "app_call"])
      expect(tools.get(name)?._meta.securitySchemes).toEqual([{ type: "oauth2", scopes: ["app_read"] }]);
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
