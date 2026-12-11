type AgentStatus = {
  appId?: string | null;
  appUrl?: string | null;
  deployStatus?: { phase?: string; error?: string } | null;
  messageCount?: number;
  fileCount?: number;
  diagnostics?: {
    turn?: { phase?: string | null; loopIndex?: number | null; heartbeatAgeMs?: number | null; heartbeatStale?: boolean | null };
    steps?: {
      items?: Array<{
        name: string;
        phase: string;
        checks?: Array<{ name: string; status: string; remediation?: string }>;
        issues?: Array<{
          code: string;
          explanation: string;
          packageEntry?: string;
          file?: string;
          compilerCode?: string;
          expectedArguments?: number;
          actualArguments?: number;
        }>;
      }>;
    };
    errors?: Array<{ code: string; explanation: string; httpStatus?: number }>;
    preview?: {
      revision?: string;
      errors?: Array<{ code: string; explanation: string; packageEntry?: string; packageVersion?: string; importer?: string }>;
    };
    evidence?: { historicalLimit?: string };
  };
  devStatus?: { state?: string; detail?: string } | null;
};

type ActivityToolResult = { id: string; content?: string; isError?: boolean };

type ActivityMessage = {
  role: string;
  internal?: boolean;
  content?: string;
  toolCalls?: Array<{ id?: string; name: string; input?: { path?: string; id?: string } }>;
  toolResults?: ActivityToolResult[];
};

function safeSummary(value: string, limit: number): string {
  return value
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|rk|pk|ghp|github_pat|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, limit);
}

export function formatAgentStatus(sessionId: string, status: AgentStatus): string {
  const state = status.devStatus?.state ?? "unknown";
  const detail = status.devStatus?.detail ? ` — ${safeSummary(status.devStatus.detail, 200)}` : "";
  const lines = [
    `Session **${sessionId}**`,
    `Status: ${state}${detail}`,
    `App: ${status.appId ?? "(not deployed yet)"}`,
    `Deploy phase: ${status.deployStatus?.phase ?? "—"}${status.deployStatus?.error ? ` (${safeSummary(status.deployStatus.error, 200)})` : ""}`,
    status.appUrl ? `Live: ${status.appUrl}` : status.appId ? `URL (once live): https://${status.appId}.freeappstore.online` : "",
    `Messages: ${status.messageCount ?? 0}`,
    status.fileCount !== undefined ? `Files: ${status.fileCount}` : "",
  ].filter(Boolean);
  const diagnostics = status.diagnostics;
  if (diagnostics) {
    const turn = diagnostics.turn;
    if (turn?.phase)
      lines.push(
        `Turn: ${turn.phase}, loop ${turn.loopIndex ?? "unknown"}${turn.heartbeatAgeMs !== null && turn.heartbeatAgeMs !== undefined ? `, heartbeat ${Math.round(turn.heartbeatAgeMs / 1000)}s ago` : ""}${turn.heartbeatStale ? " (stale; read did not alter the turn)" : ""}`,
      );
    for (const step of diagnostics.steps?.items ?? []) {
      const failures = (step.checks ?? []).filter((check) => check.status === "fail");
      for (const check of failures) lines.push(`Check failed: ${check.name}${check.remediation ? ` — ${check.remediation}` : ""}`);
      for (const issue of step.issues ?? [])
        lines.push(
          `Build issue: ${issue.code} — ${issue.explanation}${issue.packageEntry ? ` Import: ${issue.packageEntry}.` : ""}${issue.file ? ` File: ${issue.file}.` : ""}${issue.compilerCode ? ` ${issue.compilerCode}.` : ""}`,
        );
      if (step.phase === "failed" && !failures.length)
        lines.push(`Step failed: ${step.name}; detailed cause unavailable in retained evidence.`);
    }
    for (const error of (diagnostics.errors ?? []).slice(-3))
      lines.push(`Recorded error: ${error.code}${error.httpStatus ? ` (HTTP ${error.httpStatus})` : ""} — ${error.explanation}`);
    if (diagnostics.preview?.revision) lines.push(`Preview revision: ${diagnostics.preview.revision}`);
    for (const error of diagnostics.preview?.errors ?? [])
      lines.push(
        `Preview error: ${error.code} — ${error.explanation}${error.packageEntry ? ` Import: ${error.packageEntry}${error.packageVersion ? `@${error.packageVersion}` : ""}.` : ""}${error.importer ? ` File: ${error.importer}.` : ""}`,
      );
    lines.push("Diagnostics cover retained evidence only; missing historical causes and timings are unavailable.");
  }
  return lines.join("\n");
}

function isReportedError(result: ActivityToolResult): boolean {
  return (
    result.isError === true ||
    /^(?:error\b|deploy failed\b|build check failed\b|compliance check failed\b|tool .+ threw an error\b)/i.test(result.content ?? "")
  );
}

function renderToolResults(message: ActivityMessage, callsById: Map<string, string>): string {
  const results = message.toolResults ?? [];
  if (!results.length) return "[tool result] No result details recorded.";
  return results
    .map((result) => {
      const name = callsById.get(result.id);
      const outcome = isReportedError(result) ? "reported an error" : "completed";
      return `[tool result] ${name ?? "Tool"}: ${outcome}`;
    })
    .join("\n");
}

export function formatAgentActivity(sessionId: string, messages: ActivityMessage[], limit = 30, appName?: string | null): string {
  // Automatic repair/nudge prompts belong to the platform, never the creator.
  // Keep any actual tool rows, but omit hidden model-facing instruction text.
  messages = messages.filter((message) => !message.internal || message.toolCalls?.length || message.toolResults?.length);
  if (!messages.length) return `Session **${sessionId}**: no messages yet.`;
  const recent = messages.slice(-limit);
  const callsById = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) if (call.id) callsById.set(call.id, call.name);
  }
  const rendered = recent
    .map((message) => {
      if (message.toolCalls?.length) {
        const calls = message.toolCalls
          .map((call) => {
            const target = call.input?.path ?? call.input?.id;
            return `${call.name}${target ? `(${safeSummary(target, 120)})` : ""}`;
          })
          .join(", ");
        return `[agent → tools] ${calls}`;
      }
      if (message.role === "tool_result") return renderToolResults(message, callsById);
      if (message.role === "tool") return "[tool result] Outcome recorded.";
      return `**${safeSummary(message.role, 40)}:** ${(message.content ?? "").slice(0, 1200)}`;
    })
    .join("\n\n");
  return `Session **${sessionId}**${appName ? ` — ${safeSummary(appName, 100)}` : ""} (${messages.length} messages, showing ${recent.length}):\n\n${rendered}`;
}
