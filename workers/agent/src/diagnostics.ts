import { readActivity, safeActivityPath, type ToolActivity } from "../../../packages/cli/src/lib/agent-activity";
import { failedToolResult } from "./activity";
import { checksFromReport, explainChecks, readCheckDiagnostic } from "./check-diagnostics";
import type { DeployStatus } from "./deploy";
import type { Message } from "./providers/types";
import type { PreviewDiagnostics } from "./workspace";

const MAX_STEPS = 30;
const MAX_ERRORS = 10;
const timestamp = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const isoTime = (value: string) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? value : null);
const safeAppId = (value: string | null) => (value && /^[a-z][a-z0-9-]{0,30}$/.test(value) ? value : null);

/** Error classifications and fixes are authored here. Arbitrary exception text,
 * source, console output, network bodies and credentials never leave this projection. */
export function classifyDiagnostic(message: string) {
  const terminal =
    /Model response interrupted \((anthropic|openai|google)\/(response-limit|blocked|paused|incomplete-stream|provider-error)\)/.exec(
      message,
    );
  if (terminal) {
    const explanations: Record<string, string> = {
      "response-limit": "The provider reached its response/token limit before completing the step.",
      blocked: "The provider blocked the response.",
      paused: "The provider paused the response before completion.",
      "incomplete-stream": "The provider stream ended before its completion marker.",
      "provider-error": "The provider reported a terminal error while streaming.",
    };
    return { code: `provider_${terminal[2]!.replaceAll("-", "_")}`, provider: terminal[1], explanation: explanations[terminal[2]!]! };
  }
  const knownBuildIssue = buildIssues(message)[0];
  if (knownBuildIssue) return knownBuildIssue;
  const http = /(?:HTTP|status|API error)\s*[:=(]?\s*([45]\d\d)\b/i.exec(message);
  const httpStatus = http ? Number(http[1]) : undefined;
  const base = httpStatus ? { httpStatus } : {};
  if (/stalled|timed?\s*out|timeout/i.test(message))
    return { ...base, code: "timeout", explanation: "A recorded operation stopped making progress or exceeded its time limit." };
  if (/empty-no-output|stopped without a reply/i.test(message))
    return { ...base, code: "provider_empty", explanation: "The provider returned no usable reply or tool action." };
  if (/incomplete-task|step-limit|did not finish|unfinished|automatic attempts/i.test(message))
    return {
      ...base,
      code: "incomplete_turn",
      explanation: "The turn reached a completion or retry limit before finishing the requested work.",
    };
  if (httpStatus === 429 || /rate.limit/i.test(message))
    return { ...base, code: "rate_limit", explanation: "The upstream service reported a rate limit." };
  if (httpStatus === 401 || httpStatus === 403 || /invalid.api.key|authentication|unauthorized|no api key found/i.test(message))
    return { ...base, code: "authentication", explanation: "An upstream operation could not authenticate or authorize access." };
  if (/compliance|blocked/i.test(message))
    return { ...base, code: "check_failed", explanation: "A check or deployment gate failed; see retained check outcomes when available." };
  if (/dependency .* is not exported by /i.test(message))
    return { ...base, code: "package_export", explanation: "The selected package version does not export an imported entry." };
  if (
    /cannot load (?:dependency|@)|failed to fetch dynamically imported module|network request failed for dependency|importing a module script failed/i.test(
      message,
    )
  )
    return { ...base, code: "dependency_load", explanation: "The browser could not load a required dependency." };
  if (/cannot find .* imported by|missing stylesheet|cannot find asset|entry .* is missing/i.test(message))
    return { ...base, code: "workspace_import", explanation: "An imported file or asset is missing from the draft workspace." };
  if (/syntaxerror|syntax error|unexpected token|transform failed/i.test(message))
    return { ...base, code: "source_syntax", explanation: "The browser reported a source parsing or transformation failure." };
  if (httpStatus) return { ...base, code: "upstream_http", explanation: "An upstream service returned an unsuccessful HTTP status." };
  return { code: "detail_unavailable", explanation: "A failure was recorded, but no safe structured cause is retained." };
}

/** Extract compiler identifiers and numeric diagnostics only, never whole log lines. */
function buildIssues(content: string) {
  const issues: Array<{
    code: string;
    explanation: string;
    packageEntry?: string;
    file?: string;
    line?: number;
    compilerCode?: string;
    expectedArguments?: number;
    actualArguments?: number;
  }> = [];
  for (const match of content
    .slice(0, 30_000)
    .matchAll(/Missing "(\.[\w./-]{0,100})" specifier in "(@?[a-z0-9][a-z0-9._/-]{0,100})" package/g)) {
    if (/sk-|github_pat|ghp_/i.test(match[0])) continue;
    issues.push({
      code: "package_export",
      packageEntry: `${match[2]}${match[1]!.slice(1)}`,
      explanation: "The selected package version does not export an imported entry.",
    });
    if (issues.length >= 5) return issues;
  }
  for (const match of content
    .slice(0, 30_000)
    .matchAll(/(?:^|\n)([\w./-]{1,200})\((\d+),\d+\): error (TS\d{4}): Expected (\d+) arguments?, but got (\d+)/g)) {
    const file = safeActivityPath(match[1]);
    if (!file) continue;
    issues.push({
      code: "typescript_argument_count",
      file,
      line: Number(match[2]),
      compilerCode: match[3],
      expectedArguments: Number(match[4]),
      actualArguments: Number(match[5]),
      explanation: "A function call has an incompatible argument count for the installed API.",
    });
    if (issues.length >= 5) break;
  }
  return issues;
}

function dependencyContext(message: string) {
  const match = /(?:Dependency|dependency) (@?[a-z0-9][a-z0-9._/-]{0,150})(?: is not exported by| \()/i.exec(message);
  const importer = /Imported by ([\w./-]{1,200})(?:\.|$)/.exec(message)?.[1];
  const version = /@([0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]{1,30})?)(?:[). ]|$)/i.exec(message)?.[1];
  const packageEntry = match && !/(?:sk-|github_pat|ghp_)/i.test(match[1]!) ? match[1] : undefined;
  return {
    ...(packageEntry ? { packageEntry } : {}),
    ...(version ? { packageVersion: version } : {}),
    ...(importer && safeActivityPath(importer.replace(/\.$/, "")) ? { importer: importer.replace(/\.$/, "") } : {}),
  };
}

export interface DiagnosticLog {
  startedAt?: number;
  completedAt?: number;
  events: { seq: number; type: string; data: string; timestamp?: number }[];
}
export interface DiagnosticPending {
  phase: string;
  loopIndex: number;
  retries: number;
  followups?: number;
  heartbeat: number;
  startedAt: number;
}
interface DiagnosticSession {
  messages: Message[];
  errors: { timestamp: string; source: string; message: string }[];
  deployLog: { timestamp: string; phase: string; detail: string }[];
  deployStatus: DeployStatus | null;
  previewDiagnostics?: PreviewDiagnostics;
  appId: string | null;
  files: Record<string, string>;
}

type Step = ToolActivity & {
  startedAt?: number;
  completedAt?: number;
  checks?: ReturnType<typeof explainChecks>;
  checkEvidence?: "retained" | "legacy_report" | "unavailable";
  recordedAt?: number;
  issues?: ReturnType<typeof buildIssues>;
};

function diagnosticSteps(messages: Message[], log?: DiagnosticLog) {
  const steps = new Map<string, Step>();
  const calls = new Map<string, string>();
  const key = (turnId: string | undefined, id: string) => `${turnId ?? "legacy"}:${id}`;
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      const activity = readActivity({ ...call, turnId: message.turnId }, "unconfirmed");
      if (!activity) continue;
      const id = key(activity.turnId, activity.id);
      calls.set(call.id, id);
      steps.set(id, activity);
    }
    for (const result of message.toolResults ?? []) {
      const id = calls.get(result.id);
      const step = id ? steps.get(id) : undefined;
      if (!step) continue;
      step.phase = failedToolResult(step.name, result) ? "failed" : "completed";
      if (["get_build_logs", "get_ci_results", "check_deploy_status", "deploy", "push_update"].includes(step.name)) {
        const issues = buildIssues(result.content);
        if (issues.length) step.issues = issues;
      }
      if (step.name !== "run_compliance_check") continue;
      const retained = readCheckDiagnostic(result.diagnostics);
      const checks = retained?.checks ?? checksFromReport(result.content);
      step.checks = explainChecks(checks);
      step.checkEvidence = retained ? "retained" : checks.length ? "legacy_report" : "unavailable";
      if (retained) step.recordedAt = retained.recordedAt;
    }
  }
  for (const event of log?.events ?? []) {
    if (!["tool_call", "tool_progress", "tool_result"].includes(event.type)) continue;
    try {
      const value = JSON.parse(event.data);
      const activity = readActivity(value, event.type === "tool_result" ? (value.isError === true ? "failed" : "completed") : "running");
      if (!activity) continue;
      const id = key(activity.turnId, activity.id);
      const previous = steps.get(id);
      const step: Step = { ...previous, ...activity };
      const time = timestamp(event.timestamp);
      if (time !== null) {
        if (event.type !== "tool_result" && step.startedAt === undefined) step.startedAt = time;
        if (event.type === "tool_result") step.completedAt = time;
      }
      if (step.name === "run_compliance_check" && step.checkEvidence === undefined) step.checkEvidence = "unavailable";
      steps.set(id, step);
    } catch {
      /* Old or malformed events provide no diagnostic evidence. */
    }
  }
  const items = [...steps.values()].slice(-MAX_STEPS);
  let detailedChecks = 0;
  for (const step of [...items].reverse()) {
    if (step.checks?.length && ++detailedChecks > 3) delete step.checks;
  }
  return { available: steps.size, limit: MAX_STEPS, checkReportLimit: 3, items };
}

function safeDeployment(status: DeployStatus | null) {
  if (!status) return null;
  if (status.phase === "error") return { phase: "error", failure: classifyDiagnostic(status.error) };
  if (status.phase === "provisioning")
    return {
      phase: status.phase,
      steps: status.steps
        .slice(-10)
        .flatMap((step) =>
          ["GitHub repo", "Platform scaffold", "Pushing code"].includes(step.name) && ["ok", "skip", "fail"].includes(step.status)
            ? [{ name: step.name, status: step.status }]
            : [],
        ),
    };
  // Only platform phases are returned; progress strings and upstream URLs are excluded.
  return { phase: ["pushing", "building", "live"].includes(status.phase) ? status.phase : "unknown" };
}

export function sessionDiagnostics(
  session: DiagnosticSession,
  pending: DiagnosticPending | undefined,
  log: DiagnosticLog | undefined,
  revision: string,
  now: number,
  stallBudget: number,
) {
  const heartbeat = timestamp(pending?.heartbeat);
  const startedAt = timestamp(pending?.startedAt ?? log?.startedAt);
  const completedAt = timestamp(log?.completedAt);
  const phase = pending && ["main", "main-infra", "followup", "followup-infra"].includes(pending.phase) ? pending.phase : null;
  const finiteCount = (value: number | undefined) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
  const preview = session.previewDiagnostics;
  return {
    version: 1,
    observedAt: now,
    appId: safeAppId(session.appId),
    fileCount: Object.keys(session.files).length,
    messageCount: session.messages.length,
    turn: {
      active: !!pending,
      phase,
      loopIndex: finiteCount(pending?.loopIndex),
      retries: finiteCount(pending?.retries),
      followups: finiteCount(pending?.followups),
      startedAt,
      completedAt,
      lastHeartbeatAt: heartbeat,
      lastRecordedStepAt:
        (log?.events ?? []).filter((event) => event.type === "tool_result" && timestamp(event.timestamp) !== null).at(-1)?.timestamp ??
        null,
      elapsedMs: startedAt === null ? null : Math.max(0, (completedAt ?? now) - startedAt),
      heartbeatAgeMs: heartbeat === null ? null : Math.max(0, now - heartbeat),
      heartbeatStale: heartbeat === null ? null : now - heartbeat > stallBudget,
    },
    steps: diagnosticSteps(session.messages, log),
    errors: session.errors.slice(-MAX_ERRORS).map((error) => ({
      timestamp: isoTime(error.timestamp),
      source: ["alarm", "chat", "deploy", "follow-up", "agent-empty", "agent-incomplete", "agent-stream"].includes(error.source)
        ? error.source
        : "unknown",
      ...classifyDiagnostic(error.message),
    })),
    deployment: safeDeployment(session.deployStatus),
    deployTimeline: session.deployLog.slice(-10).map((entry) => ({
      timestamp: isoTime(entry.timestamp),
      phase: ["provisioning", "pushing", "building", "live", "error"].includes(entry.phase) ? entry.phase : "unknown",
    })),
    preview: {
      revision,
      reportedRevision: preview && /^[a-f0-9]{64}$/.test(preview.revision) ? preview.revision : null,
      matchesCurrentRevision: preview ? preview.revision === revision : null,
      errors: (preview?.errors ?? []).slice(0, 5).map((error) => ({ ...classifyDiagnostic(error), ...dependencyContext(error) })),
      evidence: preview ? "browser_reported" : "unavailable",
    },
    evidence: {
      stepTiming: log?.events.some((event) => timestamp(event.timestamp) !== null) ? "available_for_retained_events" : "unavailable",
      historicalLimit:
        "Only retained messages, the latest turn's bounded events and recorded errors are available. Missing causes and timings are not inferred; old public history may retain only a failure outcome.",
      previewLimit: "Preview errors are untrusted browser reports for a revision, not a server reproduction or proof that the app works.",
      excluded: ["prompts", "source_bodies", "raw_tool_output", "credentials", "full_provider_traces", "full_ci_logs"],
    },
  };
}
