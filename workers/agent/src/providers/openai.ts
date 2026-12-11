import type { GatewayConfig } from "./ai-gateway";
import { BaseAdapter } from "./base";
import { completionError } from "./completion";
import { readSSELines } from "./sse";
import { ToolCallBuffer } from "./tool-progress";
import type { Message, StreamEvent, ToolDef } from "./types";

export class OpenAIAdapter extends BaseAdapter {
  /** Provider base URL WITHOUT the `/chat/completions` suffix (appended below).
   *  OpenAI direct → `https://api.openai.com/v1`; gateway → `…/openai`;
   *  GitHub Models → `https://models.github.ai/inference`. */
  private baseUrl: string;

  constructor(
    apiKey: string,
    model: string,
    baseUrl = "https://api.openai.com/v1",
    temperature = 0.7,
    maxTokens = 16384,
    gateway?: GatewayConfig,
  ) {
    super(apiKey, model, temperature, maxTokens, gateway);
    this.baseUrl = baseUrl;
  }

  async *run(systemPrompt: string, messages: Message[], tools: ToolDef[]): AsyncGenerator<StreamEvent> {
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: this.maxTokens,
      temperature: this.temperature,
      messages: [{ role: "system", content: systemPrompt }, ...toOpenAIMessages(messages)],
      stream: true,
      stream_options: { include_usage: true },
    };

    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        ...this.gateway?.headers,
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.text();
      if (res.status === 429) {
        yield {
          type: "error",
          data: `Rate limited (429). You've hit the usage limit for this model. Wait a moment and try again, or switch to a different model/provider.\n\nDetails: ${err.slice(0, 300)}`,
        };
      } else {
        yield { type: "error", data: `API error ${res.status}: ${err.slice(0, 500)}` };
      }
      return;
    }

    yield* parseOpenAISSE(res.body!);
  }
}

function toOpenAIMessages(messages: Message[]): unknown[] {
  const out: unknown[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const msg: any = { role: "assistant" };
      if (m.content) msg.content = m.content;
      if (m.toolCalls) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.input) },
        }));
      }
      out.push(msg);
    } else if (m.role === "tool_result") {
      for (const tr of m.toolResults || []) {
        out.push({ role: "tool", tool_call_id: tr.id, content: tr.content });
      }
    }
  }
  return out;
}

async function* parseOpenAISSE(body: ReadableStream): AsyncGenerator<StreamEvent> {
  const toolAccum = new Map<number, ToolCallBuffer>();
  let finish: unknown;

  for await (const raw of readSSELines(body)) {
    let chunk: any;
    try {
      chunk = JSON.parse(raw);
    } catch {
      continue;
    }

    if (chunk.usage) {
      yield { type: "usage", data: JSON.stringify({ input: chunk.usage.prompt_tokens || 0, output: chunk.usage.completion_tokens || 0 }) };
    }

    if (chunk.error) {
      yield { type: "error", data: "Model response interrupted (openai/provider-error). Send a message to continue." };
      return;
    }
    const choice = chunk.choices?.[0];
    if (choice?.finish_reason) finish = choice.finish_reason;
    const delta = choice?.delta ?? {};

    if (delta.content) {
      yield { type: "text", data: delta.content };
    }

    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index;
        if (tc.id) toolAccum.set(idx, new ToolCallBuffer(tc.id, tc.function?.name || ""));
        const acc = toolAccum.get(idx);
        yield* acc?.update(tc.function?.name, tc.function?.arguments) ?? [];
      }
    }

    if ((finish === "tool_calls" || finish === "stop") && toolAccum.size > 0) {
      for (const [, acc] of toolAccum) {
        yield { type: "tool_call", data: JSON.stringify(acc.finish()) };
      }
      toolAccum.clear();
    }
  }

  const error = completionError("openai", finish, !!finish && toolAccum.size === 0);
  if (error) yield error;
  else yield { type: "done", data: "" };
}
