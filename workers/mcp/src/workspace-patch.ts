import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isSessionId } from "./lib.js";
import { audit, jsonText, requirePermission, type SafetyContext, type TextResult, text } from "./safety.js";

export interface WorkspacePatchContext {
  apiBase: string;
  apiService?: Fetcher;
  agentBase: string;
  agentService?: Fetcher;
  userId?: string;
  token?: string;
  safety: SafetyContext;
}
export interface AgentFilesPatch {
  session_id: string;
  revision: string;
  files: Record<string, string | null>;
}
const error = (message: string): TextResult => ({ ...text(message), isError: true });

function patchSummary(value: unknown, files: AgentFilesPatch["files"]): { changedPaths: string[]; revision: string } | null {
  if (!value || typeof value !== "object") return null;
  const result = value as { changedPaths?: unknown; revision?: unknown };
  if (
    typeof result.revision !== "string" ||
    !/^[a-f0-9]{64}$/.test(result.revision) ||
    !Array.isArray(result.changedPaths) ||
    result.changedPaths.length > Object.keys(files).length ||
    result.changedPaths.some((path) => typeof path !== "string" || !Object.hasOwn(files, path))
  )
    return null;
  return { changedPaths: result.changedPaths, revision: result.revision };
}

/** Deterministic source write: no model, reset/import, repository push or deployment. */
export async function patchAgentFiles(context: WorkspacePatchContext, input: AgentFilesPatch): Promise<TextResult> {
  for (const scope of ["runtime", "write"] as const) {
    const denied = await requirePermission(context.safety, scope, "agent_patch_files");
    if (denied) return denied;
  }
  if (!context.userId || !context.token) return error("Reconnect FreeAppStore before patching a saved workspace.");
  const entries = input.files && typeof input.files === "object" && !Array.isArray(input.files) ? Object.entries(input.files) : [];
  if (
    !isSessionId(input.session_id) ||
    !/^[a-f0-9]{64}$/.test(input.revision) ||
    !entries.length ||
    entries.length > 50 ||
    entries.some(([, content]) => content !== null && typeof content !== "string")
  )
    return error("Provide a valid saved session id, revision and 1–50 source files.");
  const body = JSON.stringify({ expectedRevision: input.revision, files: input.files });
  if (new TextEncoder().encode(body).length > 512 * 1024)
    return error("Source patch is too large. Split the reviewed changes into smaller patches.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let dispatched = false;
  try {
    const headers = { Authorization: `Bearer ${context.token}`, "Content-Type": "application/json" };
    const init: RequestInit = { method: "GET", headers, redirect: "manual", signal: controller.signal };
    // A write always requires an existing, authoritatively indexed session,
    // including namespaced MCP ids. Never create/bind a DO through a read.
    const ownerUrl = `${context.apiBase}/v1/agent/sessions/${encodeURIComponent(input.session_id)}`;
    const owner = context.apiService ? await context.apiService.fetch(ownerUrl, init) : await fetch(ownerUrl, init);
    if (!owner.ok) {
      await owner.body?.cancel();
      return error("Could not verify ownership of this saved workspace. No patch was sent.");
    }
    const record = (await owner.json()) as { session?: { id?: unknown } | null };
    if (record?.session?.id !== input.session_id)
      return error("No saved workspace is available to this account for that id. No patch was sent.");
    const url = `${context.agentBase}/session/${encodeURIComponent(input.session_id)}/workspace/files`;
    dispatched = true;
    const response = context.agentService
      ? await context.agentService.fetch(url, { ...init, method: "POST", body })
      : await fetch(url, { ...init, method: "POST", body });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 409)
        return error(
          "Patch rejected: the workspace changed or a build turn is pending. Read its current diagnostics/revision before retrying.",
        );
      if (response.status === 400 || response.status === 413)
        return error(
          "Patch rejected: use bounded source text and safe app source paths; credentials and deployment infrastructure cannot be patched.",
        );
      if ([401, 403, 404].includes(response.status))
        return error("The agent refused access to this saved workspace. No patch was confirmed.");
      return error("The source patch could not be confirmed. Read the workspace revision before retrying.");
    }
    const summary = patchSummary(await response.json(), input.files);
    if (!summary) throw new Error("invalid_response");
    await audit(context.safety, { tool: "agent_patch_files", action: "success", result: summary });
    return jsonText(summary);
  } catch {
    return error(
      dispatched
        ? "The source patch outcome is unknown. Read the workspace revision before retrying; no generation or deployment was started."
        : "Could not verify workspace ownership. No patch was sent.",
    );
  } finally {
    clearTimeout(timer);
  }
}

export function registerWorkspacePatchTool(server: McpServer, context: () => WorkspacePatchContext): void {
  server.registerTool(
    "agent_patch_files",
    {
      title: "Patch a saved builder workspace",
      description:
        "Apply reviewed source edits to an existing idle workspace without AI generation or deployment. Read agent_diagnostics for its current revision first. Requires runtime and write scopes plus session ownership. Rejects stale revisions, pending turns, hidden/credential/deployment paths and oversized patches. Returns changed paths and new revision only.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        session_id: z.string().describe("Owned saved session id from the Console URL or agent_build"),
        revision: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .describe("Current workspace revision from agent_diagnostics"),
        files: z
          .record(z.string(), z.union([z.string(), z.null()]))
          .describe("Source path to full replacement text; null deletes that source file (at most 50 paths)"),
      },
    },
    (input) => patchAgentFiles(context(), input),
  );
}
