/** Unified types across AI providers */

import type { CheckDiagnostic } from "../check-diagnostics";

export type Provider = "anthropic" | "openai" | "google" | "github" | "openrouter";

export interface AIConfig {
  provider: Provider;
  model: string;
  apiKey: string;
  temperature?: number;
  maxTokens?: number;
}

/** What funded a VibeCode turn (#16). Resolved server-side, never a key value:
 *  the user's own vault key, a key an admin provisioned for them, a platform
 *  grant (possibly with no platform key behind it), a key the browser sent, or
 *  nothing. */
export type AiSource = "vault_user" | "vault_admin" | "grant" | "grant_unfunded" | "browser_key" | "none";

export const AI_SOURCES: readonly AiSource[] = ["vault_user", "vault_admin", "grant", "grant_unfunded", "browser_key", "none"];

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  /** Bounded platform-authored check evidence, retained without the rich tool body. */
  diagnostics?: CheckDiagnostic;
  id: string;
  content: string;
  isError?: boolean;
}

export interface TokenUsage {
  input: number;
  output: number;
}

export interface StreamEvent {
  type: "text" | "tool_progress" | "tool_call" | "tool_result" | "done" | "error" | "usage";
  /** For text: the delta. For tool_call: JSON of ToolCall. For usage: JSON of TokenUsage. */
  data: string;
}

/** What the provider adapter must implement */
export interface ProviderAdapter {
  /** Run one turn of the agent loop. Yields StreamEvents. */
  run(systemPrompt: string, messages: Message[], tools: ToolDef[]): AsyncGenerator<StreamEvent>;
}

export interface Message {
  role: "user" | "assistant" | "tool_result";
  content: string;
  /** Scope public activity ids across separate turns; ignored by provider serializers. */
  turnId?: string;
  /** Only for tool_result messages */
  toolResults?: ToolResult[];
  /** Only for assistant messages that include tool calls */
  toolCalls?: ToolCall[];
  /** Platform-authored prompt (e.g. the #37 stall nudge): sent to the model,
   *  never shown to the creator as something they typed. */
  internal?: boolean;
}
