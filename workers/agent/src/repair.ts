import type { ToolCall, ToolResult } from "./providers/types";

export const MAX_MODEL_STEPS = 25;
export const MAX_INFRA_FOLLOWUPS = 10;
export const MAX_FAILED_DEPLOYMENTS = 3;
export interface RepairProgress {
  message: string;
  repairPending?: boolean;
  deploymentRequested?: boolean;
  failedDeployments?: number;
}
export function trackRepair(progress: RepairProgress, call: ToolCall, result: ToolResult, phase?: string): void {
  if (call.name === "deploy" || call.name === "push_update") {
    progress.deploymentRequested = true;
    if (result.isError) {
      progress.failedDeployments = (progress.failedDeployments ?? 0) + 1;
      progress.repairPending = true;
    }
  }
  if (progress.deploymentRequested && phase === "error") progress.repairPending = true;
  if (progress.deploymentRequested && phase === "live") progress.repairPending = false;
}

export function continuationPrompt(progress: RepairProgress, hasError: boolean, diagnosticOnly: boolean, phase?: string): string {
  const goal = `Original user request: ${JSON.stringify(progress.message.slice(0, 4096))}.`;
  const task = progress.repairPending
    ? "The deployment repair is still unresolved. Use the diagnostic evidence to fix the source, retry the deployment, and confirm its real status. A successful diagnostic read is not a completed repair."
    : progress.deploymentRequested && phase !== "live"
      ? "Deployment was requested but is not confirmed live. Continue checking its status; repair a failure using the returned evidence."
      : hasError
        ? "The last tool returned an error. Continue the original task using the evidence, fixing the cause when possible."
        : diagnosticOnly
          ? "The diagnostic read completed. Use its evidence to continue the original task; the read alone does not mean the task is complete."
          : "The tool action completed. Assess the original task and report the confirmed outcome, continuing any remaining work.";
  return `${goal}\n${task}\nUse tools for remaining work. If blocked, explain the concrete blocker. Do not claim deployment is live without a live deployment status.`;
}

export const REPAIR_UNRESOLVED = "The deployment repair is still unresolved. Your files are saved. Send a message to continue.";
export const REPAIR_ATTEMPT_LIMIT =
  "Stopped after 3 unsuccessful deployment attempts. The repair is still unresolved. Your files are saved. Send a message to continue.";
export function actionLimitNotice(repairPending?: boolean): string {
  return repairPending
    ? "Stopped at this turn's automatic action limit while the deployment repair was still unresolved. Your files are saved. Send a message to continue."
    : "Stopped at this turn's automatic action limit. Your files are saved. Send a message to continue.";
}
