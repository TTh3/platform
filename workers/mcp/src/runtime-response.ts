/** Drain bounded runtime replies at the edge before handing them to an external
 * consumer. Adapter-owned timers and payload references have finite lifetimes;
 * cancellation of upstream library work is best effort.
 */
export const RUNTIME_REPLY_BYTES = 64 * 1024;
export const RUNTIME_REPLY_DEADLINE_MS = 15_000;

type Handler<E> = {
  fetch(request: Request, env: E, ctx: ExecutionContext): Response | Promise<Response>;
};
type RuntimeRequest = { id: string | number; method: string; params: { name: string } };
const TOOLS = new Set(["list_open_apps", "app_tools", "app_call"]);
const APP_SCOPES = new Set(["app_read", "app_write", "app_destructive"]);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const runtimeCall = (value: unknown): boolean =>
  record(value) && value.method === "tools/call" && record(value.params) && TOOLS.has(value.params.name as string);
function builderOnly(ctx: ExecutionContext): boolean {
  const props = (ctx as ExecutionContext & { props?: { scopes?: unknown } }).props;
  return !!props && Array.isArray(props.scopes) && !props.scopes.some((scope) => APP_SCOPES.has(scope));
}
function boundedId(value: unknown): value is RuntimeRequest {
  if (!record(value)) return false;
  return (
    (typeof value.id === "number" && Number.isFinite(value.id)) ||
    (typeof value.id === "string" && new TextEncoder().encode(value.id).byteLength <= 128)
  );
}

class ResponseLimit extends Error {}

function cancel(reader: ReadableStreamDefaultReader<Uint8Array> | null, response?: Response): void {
  // Cancellation itself is not permitted to extend the response deadline.
  try {
    const pending = reader ? reader.cancel("bounded_runtime_response") : response?.body?.cancel("bounded_runtime_response");
    pending?.catch(() => {});
  } catch {
    /* Already drained, locked elsewhere or disconnected. */
  }
}

function rejected(message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32600, message } },
    { status: 400, headers: { "Cache-Control": "no-store" } },
  );
}

function unknown(request: RuntimeRequest, response?: Response): Response {
  const headers = new Headers(response?.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  return Response.json(
    {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: "The live app operation's outcome is unknown because its response could not be delivered within the response limits. It may already have completed or may still complete. Inspect app state before deciding what to do; do not automatically retry a mutation.",
          },
        ],
      },
    },
    { headers },
  );
}

/** Only the three live-app tools use this transient buffer. Other tools and the
 * optional standalone notification GET keep their existing transport behavior.
 * Authentication/session binding belongs outside this handler.
 */
export function withRuntimeResponseBuffer<E>(inner: Handler<E>): Handler<E> {
  return {
    async fetch(request, env, ctx) {
      if (request.method !== "POST") return inner.fetch(request, env, ctx);
      // Verified builder-only grants cannot operate device runtime tools. Do
      // not clone/parse their potentially large file-update requests again.
      if (builderOnly(ctx)) return inner.fetch(request, env, ctx);
      let value: unknown;
      try {
        // Production bounds the complete incoming body before authentication.
        // Parse a clone; the protocol handler still receives its original bytes.
        value = await request.clone().json();
      } catch {
        return inner.fetch(request, env, ctx);
      }
      if (Array.isArray(value)) {
        if (value.some(runtimeCall)) return rejected("Live app tools require individual requests. No app operation was dispatched.");
        return inner.fetch(request, env, ctx);
      }
      if (!runtimeCall(value)) return inner.fetch(request, env, ctx);
      if (!boundedId(value)) return rejected("Live app requests require a bounded request id. No app operation was dispatched.");
      const call = value as RuntimeRequest;
      if (request.signal.aborted) return unknown(call);
      const controller = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let response: Response | undefined;
      let abandoning = false;
      let rejectDeadline: (error: ResponseLimit) => void = () => {};
      const deadline = new Promise<never>((_resolve, reject) => {
        rejectDeadline = reject;
      });
      const expire = () => {
        controller.abort();
        cancel(reader, response);
        rejectDeadline(new ResponseLimit());
      };
      const timer = setTimeout(expire, RUNTIME_REPLY_DEADLINE_MS);
      request.signal.addEventListener("abort", expire, { once: true });
      // Request cancellation is best effort: a tool may already have run or an
      // upstream handler may ignore abort. Never translate that into a safe retry.
      const pendingResponse = Promise.resolve()
        .then(() => inner.fetch(new Request(request, { signal: controller.signal }), env, ctx))
        .then((received) => {
          response = received;
          if (abandoning) cancel(null, received);
          return received;
        });
      try {
        response = await Promise.race([pendingResponse, deadline]);
        if (!response.body) throw new ResponseLimit();
        const declared = response.headers.get("Content-Length");
        if (declared && /^\d+$/.test(declared) && Number(declared) > RUNTIME_REPLY_BYTES) throw new ResponseLimit();
        const activeReader = response.body.getReader();
        reader = activeReader;
        const reading = (async () => {
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          try {
            while (true) {
              const chunk = await activeReader.read();
              if (chunk.done) break;
              bytes += chunk.value.byteLength;
              if (bytes > RUNTIME_REPLY_BYTES) throw new ResponseLimit();
              chunks.push(chunk.value);
            }
            const body = new Uint8Array(bytes);
            let offset = 0;
            for (const chunk of chunks) {
              body.set(chunk, offset);
              offset += chunk.byteLength;
            }
            return body;
          } finally {
            activeReader.releaseLock();
            if (reader === activeReader) reader = null;
          }
        })();
        const body = await Promise.race([reading, deadline]);
        const headers = new Headers(response.headers);
        headers.delete("Content-Length");
        headers.set("Cache-Control", "no-store");
        // This body is fully materialized: downstream backpressure cannot keep
        // the inner SSE writer, its keepalive or the internal socket waiting.
        return new Response(body, { status: response.status, statusText: response.statusText, headers });
      } catch {
        abandoning = true;
        controller.abort();
        cancel(reader, response);
        return unknown(call, response);
      } finally {
        clearTimeout(timer);
        request.signal.removeEventListener("abort", expire);
      }
    },
  };
}
