import { afterEach, describe, expect, it, vi } from "vitest";
import { runtimeScopeChallenge } from "./runtime.js";
import { RUNTIME_REPLY_BYTES, RUNTIME_REPLY_DEADLINE_MS, withRuntimeResponseBuffer } from "./runtime-response.js";

const ctx = {} as ExecutionContext;
const value = (name = "app_call", id: string | number = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});
const request = (body: unknown = value(), signal?: AbortSignal) =>
  new Request("https://mcp.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
const result = async (response: Response) => {
  expect(response.status).toBe(200);
  const data = (await response.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
  expect(data.result.isError).toBe(true);
  expect(data.result.content[0]?.text).toContain("outcome is unknown");
  expect(data.result.content[0]?.text).toContain("do not automatically retry");
  return data;
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("bounded edge runtime response delivery", () => {
  it.each(["application/json", "text/event-stream"])("preserves OAuth step-up metadata on the %s wire", async (type) => {
    const result = runtimeScopeChallenge(
      { apiBase: "", token: "secret", scopes: ["app_read"] },
      ["app_read", "app_write"],
      "No app operation was executed.",
    );
    const message = { jsonrpc: "2.0", id: 1, result };
    const body = type === "application/json" ? JSON.stringify(message) : `event: message\ndata: ${JSON.stringify(message)}\n\n`;
    const inner = { fetch: async () => new Response(body, { headers: { "Content-Type": type } }) };
    const reply = await withRuntimeResponseBuffer(inner).fetch(request(), {}, ctx);
    const raw = await reply.text();
    expect(raw).toBe(body);
    expect(raw).toContain("mcp/www_authenticate");
    expect(raw).not.toContain("secret");
  });
  it("does not clone or parse builder-only requests after verified scope gating", async () => {
    const input = request(value("update_files"));
    const clone = vi.spyOn(input, "clone");
    const original = new Response("unchanged builder reply");
    const inner = { fetch: vi.fn(async () => original) };
    const context = { props: { scopes: ["read", "write", "runtime"] } } as unknown as ExecutionContext;
    expect(await withRuntimeResponseBuffer(inner).fetch(input, {}, context)).toBe(original);
    expect(clone).not.toHaveBeenCalled();
    expect(inner.fetch).toHaveBeenCalledOnce();
  });

  it("drains a backpressured inner writer completely before the external body is read", async () => {
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const bytes = new TextEncoder().encode('event: message\ndata: {"result":"synthetic"}\n\n');
    let innerFinished = false;
    const writing = (async () => {
      await writer.write(bytes);
      await writer.close();
      innerFinished = true;
    })();
    const inner = {
      fetch: vi.fn(
        async () =>
          new Response(stream.readable, {
            headers: { "Content-Type": "text/event-stream", "mcp-session-id": "internal-session", "mcp-protocol-version": "2025-03-26" },
          }),
      ),
    };
    const response = await withRuntimeResponseBuffer(inner).fetch(request(), {}, ctx);
    await writing;
    expect(innerFinished).toBe(true);
    expect(response.bodyUsed).toBe(false);
    expect(response.headers.get("mcp-session-id")).toBe("internal-session");
    expect(response.headers.get("mcp-protocol-version")).toBe("2025-03-26");
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(inner.fetch).toHaveBeenCalledOnce();
  });

  it.each(["list_open_apps", "app_tools", "app_call"])("buffers only the exact runtime tool %s", async (name) => {
    const response = await withRuntimeResponseBuffer({ fetch: async () => new Response("complete") }).fetch(request(value(name)), {}, ctx);
    expect(await response.text()).toBe("complete");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("preserves a complete response at exactly the byte limit", async () => {
    const bytes = new Uint8Array(RUNTIME_REPLY_BYTES).fill(65);
    const response = await withRuntimeResponseBuffer({ fetch: async () => new Response(bytes) }).fetch(request(), {}, ctx);
    expect((await response.arrayBuffer()).byteLength).toBe(RUNTIME_REPLY_BYTES);
  });

  it("cancels oversized actual chunks after releasing the reader without waiting for cancellation", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(RUNTIME_REPLY_BYTES + 1));
      },
      cancel,
    });
    const response = await withRuntimeResponseBuffer({
      fetch: async () => new Response(stream, { headers: { "mcp-session-id": "internal-session" } }),
    }).fetch(request(), {}, ctx);
    await result(response);
    expect(response.headers.get("mcp-session-id")).toBe("internal-session");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects an oversized declared body before any read and cancels it", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const response = await withRuntimeResponseBuffer({
      fetch: async () => new Response(stream, { headers: { "Content-Length": String(RUNTIME_REPLY_BYTES + 1) } }),
    }).fetch(request(), {}, ctx);
    await result(response);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("bounds a silent inner response by the absolute deadline even when cancel never resolves", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = withRuntimeResponseBuffer({
      fetch: async () => {
        started();
        return new Response(new ReadableStream<Uint8Array>({ cancel }));
      },
    }).fetch(request(), {}, ctx);
    await ready;
    await vi.advanceTimersByTimeAsync(RUNTIME_REPLY_DEADLINE_MS);
    await result(await pending);
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("includes handler startup in the deadline and cancels an eventual late response", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    let finish!: (response: Response) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = withRuntimeResponseBuffer({
      fetch: () => {
        started();
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      },
    }).fetch(request(), {}, ctx);
    await ready;
    await vi.advanceTimersByTimeAsync(RUNTIME_REPLY_DEADLINE_MS);
    await result(await pending);
    finish(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("observes caller cancellation without keeping its deadline timer alive", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const cancel = vi.fn();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = withRuntimeResponseBuffer({
      fetch: async () => {
        started();
        return new Response(new ReadableStream({ cancel }));
      },
    }).fetch(request(value(), caller.signal), {}, ctx);
    await ready;
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await result(await pending);
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects mixed or runtime-only batches before dispatch", async () => {
    const inner = { fetch: vi.fn() };
    const handler = withRuntimeResponseBuffer(inner);
    for (const body of [[value()], [value("sdk_reference"), value("app_tools")]]) {
      const response = await handler.fetch(request(body), {}, ctx);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("No app operation was dispatched");
    }
    expect(inner.fetch).not.toHaveBeenCalled();
  });

  it("leaves other tool calls, non-runtime batches and standalone GET streams untouched", async () => {
    const original = new Response("unmodified");
    const inner = { fetch: vi.fn(async () => original) };
    const handler = withRuntimeResponseBuffer(inner);
    for (const input of [request(value("agent_build")), request([value("sdk_reference")]), new Request("https://mcp.test/mcp")])
      expect(await handler.fetch(input, {}, ctx)).toBe(original);
    expect(inner.fetch).toHaveBeenCalledTimes(3);
  });

  it("bounds reflected request identifiers before any actor dispatch", async () => {
    const inner = { fetch: vi.fn() };
    const response = await withRuntimeResponseBuffer(inner).fetch(request(value("app_call", "x".repeat(129))), {}, ctx);
    expect(response.status).toBe(400);
    expect(inner.fetch).not.toHaveBeenCalled();
  });

  it("returns content-free unknown outcomes without retrying or logging provider exceptions", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    const inner = {
      fetch: vi.fn(async () => {
        throw new Error("synthetic-private-content");
      }),
    };
    const response = await withRuntimeResponseBuffer(inner).fetch(request(), {}, ctx);
    const data = await result(response);
    expect(JSON.stringify(data)).not.toContain("synthetic-private-content");
    expect(inner.fetch).toHaveBeenCalledOnce();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("reports body failures without leaking their contents or leaving deadline timers", async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("synthetic-private-body-error"));
      },
    });
    const response = await withRuntimeResponseBuffer({ fetch: async () => new Response(stream) }).fetch(request(), {}, ctx);
    const data = await result(response);
    expect(JSON.stringify(data)).not.toContain("synthetic-private-body-error");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not dispatch an already cancelled runtime call", async () => {
    const caller = new AbortController();
    caller.abort();
    const inner = { fetch: vi.fn() };
    await result(await withRuntimeResponseBuffer(inner).fetch(request(value(), caller.signal), {}, ctx));
    expect(inner.fetch).not.toHaveBeenCalled();
  });

  it("does not turn a missing RPC reply into a long client-side wait", async () => {
    const response = await withRuntimeResponseBuffer({ fetch: async () => new Response(null, { status: 204 }) }).fetch(request(), {}, ctx);
    await result(response);
  });
});
