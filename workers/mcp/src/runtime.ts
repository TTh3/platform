/** Hosted access to deliberately activated, device-local app tools (#963).
 *
 * This path never writes an audit record containing application content. Runtime
 * traffic is bounded and event-driven; there is no background discovery/polling.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { jsonText, parseScopes, type TextResult, text } from "./safety.js";

export const RUNTIME_ARGUMENT_BYTES = 8 * 1024;
export const RUNTIME_RESPONSE_BYTES = 64 * 1024;
export const RUNTIME_HTTP_TIMEOUT_MS = 12_000;

export interface RuntimeContext {
  apiBase: string;
  apiService?: Fetcher;
  token?: string;
  scopes?: string[] | null;
  readOnly?: boolean;
  disabled?: boolean;
}

type RuntimePermission = "app_read" | "app_write" | "app_destructive";
type Target = { app_id: string; session_id: string };
type Call = Target & { tool: string; args?: Record<string, unknown> };

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const CALL = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
const targetSchema = {
  app_id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .describe("App id from list_open_apps."),
  session_id: z
    .string()
    .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/)
    .describe("Exact active device session id from list_open_apps. Never substitute another session."),
};
const error = (message: string): TextResult => ({ ...text(message), isError: true });
const uncertain =
  "The app operation's outcome is unknown. It may already have run. Inspect the selected app's current state before deciding what to do; do not automatically repeat a mutation.";
const ACCESS_GUIDE = "https://freeappstore.online/connect-ai#permissions";
const RESOURCE_METADATA = "https://mcp.freeappstore.online/.well-known/oauth-protected-resource/mcp";
const APP_SCOPES: RuntimePermission[] = ["app_read", "app_write", "app_destructive"];
const oauth = (scopes: RuntimePermission[]) => ({ securitySchemes: [{ type: "oauth2", scopes }] });

/** A challenge requests fresh user consent; it never changes an existing grant.
 * Keep the current scopes so step-up does not inadvertently drop other access. */
export function runtimeScopeChallenge(context: RuntimeContext, required: RuntimePermission[], message: string): TextResult {
  const scopes = [...new Set([...parseScopes(context.scopes), ...required])];
  return {
    ...error(message),
    _meta: {
      "mcp/www_authenticate": [
        `Bearer resource_metadata="${RESOURCE_METADATA}", error="insufficient_scope", error_description="Approve the required live app permissions to continue", scope="${scopes.join(" ")}"`,
      ],
    },
  };
}

/** No default/legacy grant enables device data access. app_write also requires app_read. */
export function runtimePermissions(context: RuntimeContext): RuntimePermission[] {
  const scopes = parseScopes(context.scopes);
  if (!scopes.includes("app_read")) return [];
  const permissions: RuntimePermission[] = ["app_read"];
  if (!context.readOnly && scopes.includes("app_write")) {
    permissions.push("app_write");
    if (scopes.includes("app_destructive")) permissions.push("app_destructive");
  }
  return permissions;
}

function gate(context: RuntimeContext): TextResult | null {
  if (context.disabled) return error("Live app access is temporarily disabled. No app operation was dispatched.");
  if (!context.token)
    return runtimeScopeChallenge(
      context,
      ["app_read"],
      "Sign in to FreeAppStore and explicitly allow live app access. No app operation was dispatched.",
    );
  if (!runtimePermissions(context).includes("app_read")) {
    return runtimeScopeChallenge(
      context,
      ["app_read"],
      `This assistant connection lacks MCP scope "app_read". Granted scopes: ${parseScopes(context.scopes).join(", ") || "none"}. ` +
        'The app\'s "Connected" status only confirms its device session is available. Approve the additional live app permissions when your assistant prompts you. ' +
        `No app operation was dispatched. If no authorization prompt appears, refresh the connector's tools and try again. Setup: ${ACCESS_GUIDE}`,
    );
  }
  return null;
}

/** Only the relay's pre-dispatch permission gate can allow a safe step-up. */
function permissionChallenge(context: RuntimeContext, data: Record<string, unknown>, status: number): TextResult | null {
  if (status !== 403 || data.error !== "missing_app_runtime_permission" || data.outcome !== "not_executed") return null;
  const required = data.required_scopes;
  if (
    !Array.isArray(required) ||
    !required.includes("app_read") ||
    !required.every((scope): scope is RuntimePermission => typeof scope === "string" && APP_SCOPES.includes(scope as RuntimePermission)) ||
    !required.some((scope) => !runtimePermissions(context).includes(scope))
  )
    return null;
  if (context.readOnly)
    return error("This connection is configured as read-only and cannot change app data. No app operation was executed.");
  return runtimeScopeChallenge(
    context,
    required,
    "Approve the additional live app permissions to perform this operation. No app operation was executed.",
  );
}

async function readBounded(response: Response): Promise<string> {
  const length = response.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > RUNTIME_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error("response_too_large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let value = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > RUNTIME_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("response_too_large");
      }
      value += decoder.decode(chunk.value, { stream: true });
    }
    return value + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function backendError(context: RuntimeContext, data: Record<string, unknown>, status: number, isCall: boolean): TextResult {
  const detail = typeof data.error === "string" ? data.error.slice(0, 300) : `HTTP ${status}`;
  if (isCall && data.outcome !== "not_executed") return error(`${detail}. ${uncertain}`);
  const challenge = isCall ? permissionChallenge(context, data, status) : null;
  return (
    challenge ??
    error(
      `${detail}. ${isCall ? "No app operation was executed. " : ""}Check the selected session, access permissions and usage limits. If its session expired, activate AI access in the app again.`,
    )
  );
}

/** Every call validates the backend session again. A transport failure after
 * dispatch cannot be presented as a confirmed failure of a device mutation.
 */
async function request(context: RuntimeContext, path: string, body?: unknown, isCall = false): Promise<TextResult> {
  const denied = gate(context);
  if (denied) return denied;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RUNTIME_HTTP_TIMEOUT_MS);
  let failureStage: "network" | "response_limit" | "invalid_json" = "network";
  try {
    const url = `${context.apiBase}${path}`;
    const init: RequestInit = {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${context.token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      // Workerd supports manual redirects; never forward the session bearer to
      // a redirected destination, even when a backend route is misconfigured.
      redirect: "manual",
    };
    const response = context.apiService ? await context.apiService.fetch(url, init) : await fetch(url, init);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return error(isCall ? uncertain : "Live app access refused a backend redirect. No request was forwarded to its destination.");
    }
    failureStage = "response_limit";
    const raw = await readBounded(response);
    failureStage = "invalid_json";
    const result: unknown = JSON.parse(raw);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("invalid_response");
    const data = result as Record<string, unknown>;
    if (!response.ok || typeof data.error === "string") return backendError(context, data, response.status, isCall);
    return text(JSON.stringify(result));
  } catch {
    return error(
      isCall
        ? uncertain
        : `Could not reach live app access within its response limits (${failureStage}). Check the connection and activate AI access in the app, then discover sessions again.`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

export function createRuntimeHandlers(context: () => RuntimeContext) {
  return {
    listOpenApps: () => request(context(), "/v1/runtime/apps"),
    appTools: (target: Target) => request(context(), "/v1/runtime/tools", target),
    appCall: (call: Call): Promise<TextResult> => {
      const snapshot = context();
      const denied = gate(snapshot);
      if (denied) return Promise.resolve(denied);
      let size: number;
      try {
        size = new TextEncoder().encode(JSON.stringify(call.args ?? {})).byteLength;
      } catch {
        return Promise.resolve(error("Tool arguments must be a JSON object. No app operation was dispatched."));
      }
      if (size > RUNTIME_ARGUMENT_BYTES)
        return Promise.resolve(error("Tool arguments exceed 8 KiB. Ask for a smaller operation; no app operation was dispatched."));
      return request(snapshot, "/v1/runtime/call", { ...call, args: call.args ?? {}, permissions: runtimePermissions(snapshot) }, true);
    },
  };
}

function connectionPermissions(snapshot: RuntimeContext, requested?: "read" | "read_write"): TextResult {
  const permissions = snapshot.token && !snapshot.disabled ? runtimePermissions(snapshot) : [];
  if (requested) {
    if (snapshot.disabled) return error("Live app access is temporarily disabled. No app operation was dispatched.");
    if (snapshot.readOnly && requested === "read_write")
      return error("This connection is configured as read-only and cannot change app data. No app operation was dispatched.");
    const required: RuntimePermission[] = requested === "read_write" ? ["app_read", "app_write"] : ["app_read"];
    if (required.some((scope) => !permissions.includes(scope)))
      return runtimeScopeChallenge(
        snapshot,
        required,
        "Approve the requested live app permissions. This request does not read device data or execute any app operation.",
      );
  }
  return jsonText({
    signed_in: !!snapshot.token,
    live_access_enabled: !snapshot.disabled,
    read_only: !!snapshot.readOnly,
    granted_scopes: parseScopes(snapshot.scopes),
    live_app_permissions: permissions,
    can_read_live_apps: permissions.includes("app_read"),
    can_change_live_apps: permissions.includes("app_write"),
    required_scopes: { read: ["app_read"], change: ["app_read", "app_write"] },
    help: 'An app showing "Connected" confirms its device session, not this assistant\'s permission. The connector must request the required scopes before reconnecting for explicit consent. A read-only connection cannot change app data.',
    setup_url: ACCESS_GUIDE,
  });
}

export function registerRuntimeTools(server: McpServer, context: () => RuntimeContext): void {
  const handlers = createRuntimeHandlers(context);
  server.registerTool(
    "connection_permissions",
    {
      title: "Check this assistant's app access",
      description:
        "Show this OAuth connection's granted scopes and effective live app permissions without reading any device data. Optionally request_live_access read or read_write to ask for fresh explicit OAuth consent; this does not read device data or execute any app action. app_read allows device reads; app_write also allows changes. Publishing read/write scopes do not grant device access.",
      annotations: READ,
      _meta: oauth([]),
      inputSchema: { request_live_access: z.enum(["read", "read_write"]).optional() },
    },
    async ({ request_live_access }) => connectionPermissions(context(), request_live_access),
  );
  if (!context().readOnly)
    server.registerTool(
      "request_live_app_changes",
      {
        title: "Request permission to change live apps",
        description:
          "Request explicit OAuth consent to read and change activated phone/browser app data. Call only when the user wants live app changes. This tool does not read device data or execute any app action. Its static OAuth policy lets clients retain app_write during reconnection; after approval it reports effective connection permissions. It grants no destructive permission.",
        annotations: READ,
        _meta: oauth(["app_read", "app_write"]),
        inputSchema: {},
      },
      async () => connectionPermissions(context(), "read_write"),
    );
  server.registerTool(
    "list_open_apps",
    {
      title: "List active app sessions",
      description:
        "List this account's phone/browser sessions explicitly offering live AI access, including app id, exact session id, label and tool names. This reads device session metadata, not published-app ownership. Requires app_read. If none are available, ask the user to open the app and activate AI access. Do not poll.",
      annotations: READ,
      _meta: oauth(["app_read"]),
      inputSchema: {},
    },
    handlers.listOpenApps,
  );
  server.registerTool(
    "app_tools",
    {
      title: "Inspect live app tools",
      description:
        "Get the tools, JSON Schemas and readOnly/destructive flags exposed by one explicitly selected active device session. Requires app_read. Call before app_call; retain its exact app_id and session_id.",
      annotations: READ,
      _meta: oauth(["app_read"]),
      inputSchema: targetSchema,
    },
    handlers.appTools,
  );
  server.registerTool(
    "app_call",
    {
      title: "Operate a live app session",
      description:
        "Run one deliberately exposed tool on the selected phone/browser session's local data; mutations update that live app. Requires app_read, plus app_write for mutations and app_destructive for destructive tools. Publishing scopes grant none of these. Access may expire or be stopped by the user. The app must remain available. A timeout or disconnect can mean the operation already ran: inspect state and never blindly retry a mutation. Arguments/results pass through FAS to this AI client/provider; they are not stored as app data.",
      annotations: CALL,
      // app_call multiplexes read/write tools; the relay challenges for the
      // exact tool's additional scopes before dispatching a mutation.
      _meta: oauth(["app_read"]),
      inputSchema: {
        ...targetSchema,
        tool: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
        args: z.record(z.string(), z.unknown()).optional(),
      },
    },
    handlers.appCall,
  );
}
