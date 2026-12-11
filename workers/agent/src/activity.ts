import { activityLabel, activityPayload, readActivity } from "../../../packages/cli/src/lib/agent-activity";
import { readCheckDiagnostic } from "./check-diagnostics";
import type { Message, ToolCall, ToolResult } from "./providers/types";

const TOOL_EVENTS = new Set(["tool_call", "tool_progress", "tool_result"]);

export function publicEvent<T extends { type: string; data: string }>(event: T, turnId?: string): T | null {
  if (!TOOL_EVENTS.has(event.type)) return event;
  const data = safeToolEvent(event.type, event.data, turnId);
  return data === null ? null : { ...event, data };
}

export function safeToolEvent(type: string, data: string, turnId?: string): string | null {
  try {
    const input = JSON.parse(data);
    const fallback =
      type === "tool_result" ? (input.isError === true ? "failed" : input.isError === false ? "completed" : "unconfirmed") : "queued";
    const activity = readActivity(
      { ...input, ...(turnId ? { turnId } : {}), ...(input.isError === true ? { phase: "failed" } : {}) },
      fallback,
    );
    if (!activity) return null;
    if (type === "tool_result") {
      const { name, ...safe } = activityPayload(activity);
      return JSON.stringify({ ...safe, tool: name, isError: input.isError === true });
    }
    return JSON.stringify(activityPayload(activity));
  } catch {
    return null;
  }
}

/** Text stays internal. The UI receives a boolean outcome, never an error containing source or secrets. */
export function failedToolResult(name: string, result: Pick<ToolResult, "content" | "isError">): boolean {
  if (typeof result.isError === "boolean") return result.isError;
  if (
    /^(?:Error:|Unknown (?:infra )?tool:|Tool [^\n]+ threw an error:|Fetch error:|Could not (?:read registry|reach audit API)|Audit API returned [45]\d\d)/i.test(
      result.content,
    )
  )
    return true;
  if (name === "deploy" || name === "push_update") return /\b(?:FAILED|BLOCKED)\b/i.test(result.content);
  if (name === "run_compliance_check") return /^FAIL:/m.test(result.content);
  return name === "fetch_url" && /^[45]\d\d\b/.test(result.content);
}

export function toolResultEvent(call: ToolCall, result: ToolResult) {
  const activity = readActivity(call, failedToolResult(call.name, result) ? "failed" : "completed");
  if (!activity) return { id: call.id, tool: "unknown", isError: true, phase: "failed" };
  const { name, ...safe } = activityPayload(activity);
  return { ...safe, tool: name, isError: activity.phase === "failed" };
}

/** Display history / D1 backup is intentionally different from the model's rich working history. */
export function publicHistory(messages: Message[]) {
  const calls = new Map<string, ToolCall>();
  return messages.map((message) => {
    for (const call of message.toolCalls || []) calls.set(call.id, call);
    return {
      role: message.role,
      content: message.role === "tool_result" ? "" : message.content,
      ...(message.internal ? { internal: true } : {}),
      ...(message.turnId ? { turnId: message.turnId } : {}),
      toolCalls: message.toolCalls?.flatMap((call) => {
        const activity = readActivity({ ...call, turnId: message.turnId }, "unconfirmed");
        return activity ? [activityPayload(activity)] : [];
      }),
      toolResults: message.toolResults?.flatMap((result) => {
        const call = calls.get(result.id);
        if (!call) return [];
        const activity = readActivity(call, failedToolResult(call.name, result) ? "failed" : "completed");
        if (!activity) return [];
        const diagnostics = readCheckDiagnostic(result.diagnostics);
        return [
          {
            id: activity.id,
            isError: activity.phase === "failed",
            phase: activity.phase,
            content: activityLabel(activity),
            ...(diagnostics ? { diagnostics } : {}),
          },
        ];
      }),
    };
  });
}
