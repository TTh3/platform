import type { StreamEvent } from "./types";

/** Only fixed diagnostic codes leave adapters; provider payloads may contain private input. */
export function completionError(provider: string, reason: unknown, complete: boolean): StreamEvent | null {
  if (
    complete &&
    (reason === undefined || ["end_turn", "tool_use", "stop_sequence", "stop", "tool_calls", "STOP"].includes(String(reason)))
  )
    return null;
  const code = ["max_tokens", "length", "MAX_TOKENS"].includes(String(reason))
    ? "response-limit"
    : ["content_filter", "refusal", "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT"].includes(String(reason))
      ? "blocked"
      : reason === "pause_turn"
        ? "paused"
        : "incomplete-stream";
  return {
    type: "error",
    data: `Model response interrupted (${provider}/${code}). No tools from this incomplete step were run. Send a message to continue.`,
  };
}
