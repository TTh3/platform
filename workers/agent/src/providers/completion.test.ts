import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicAdapter } from "./anthropic";
import { GoogleAdapter } from "./google";
import { OpenAIAdapter } from "./openai";
import { ToolCallBuffer } from "./tool-progress";
import type { ProviderAdapter, StreamEvent } from "./types";

afterEach(() => vi.unstubAllGlobals());

async function events(adapter: ProviderAdapter, chunks: unknown[]) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(""))));
  const result: StreamEvent[] = [];
  for await (const event of adapter.run("system", [], [])) result.push(event);
  return result;
}

describe("provider completion diagnostics (#980)", () => {
  it.each([
    [
      "anthropic",
      new AnthropicAdapter("key", "model"),
      { type: "message_delta", delta: { stop_reason: "max_tokens" } },
      { type: "message_stop" },
    ],
    ["openai", new OpenAIAdapter("key", "model"), { choices: [{ finish_reason: "length" }] }],
    ["google", new GoogleAdapter("key", "model"), { candidates: [{ finishReason: "MAX_TOKENS" }] }],
  ] as const)("reports %s response limits instead of success", async (_name, adapter, ...chunks) => {
    const result = await events(adapter, chunks);
    expect(result.at(-1)).toMatchObject({ type: "error", data: expect.stringContaining("response-limit") });
    expect(result.some((event) => event.type === "done")).toBe(false);
  });

  it.each([
    [
      "anthropic",
      new AnthropicAdapter("key", "model"),
      { type: "content_block_delta", delta: { type: "text_delta", text: "Now let me build" } },
    ],
    ["openai", new OpenAIAdapter("key", "model"), { choices: [{ delta: { content: "Now let me build" } }] }],
    ["google", new GoogleAdapter("key", "model"), { candidates: [{ content: { parts: [{ text: "Now let me build" }] } }] }],
  ] as const)("reports %s EOF without a provider completion marker", async (_name, adapter, chunk) => {
    const result = await events(adapter, [chunk]);
    expect(result.at(-1)).toMatchObject({ type: "error", data: expect.stringContaining("incomplete-stream") });
  });

  it("reads OpenAI finish-only chunks and Google finish-only chunks", async () => {
    for (const [adapter, chunks] of [
      [new OpenAIAdapter("key", "model"), [{ choices: [{ finish_reason: "stop" }] }]],
      [new GoogleAdapter("key", "model"), [{ candidates: [{ finishReason: "STOP" }] }]],
    ] as const)
      expect(await events(adapter, [...chunks])).toEqual([{ type: "done", data: "" }]);
  });

  it("rejects malformed tool JSON without exposing it; allows empty argument tools", () => {
    const buffer = new ToolCallBuffer("call", "write_file");
    buffer.update(undefined, '{"path":"web/src/App.tsx","content":"PRIVATE');
    expect(() => buffer.finish()).toThrow(/incomplete/);
    expect(() => buffer.finish()).not.toThrow(/PRIVATE/);
    expect(new ToolCallBuffer("list", "list_files").finish().input).toEqual({});
  });
});
