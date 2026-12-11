import { activityPayload, preparingActivity } from "../../../../packages/cli/src/lib/agent-activity";
import type { StreamEvent, ToolCall } from "./types";

/** Full arguments stay internal; only changing, allowlisted progress leaves this buffer. */
export class ToolCallBuffer {
  private arguments = "";
  private progress = "";
  private lastProgressAt = 0;

  constructor(
    private id: string,
    private name: string,
  ) {}

  update(name?: string, chunk = ""): StreamEvent[] {
    if (name) this.name = name;
    this.arguments += chunk;
    const activity = preparingActivity(this.id, this.name, this.arguments);
    if (!activity) return [];
    const data = JSON.stringify(activityPayload(activity));
    if (data === this.progress && Date.now() - this.lastProgressAt < 1000) return [];
    this.progress = data;
    this.lastProgressAt = Date.now();
    return [{ type: "tool_progress", data }];
  }

  finish(): ToolCall {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(this.arguments || "{}");
    } catch {
      throw new Error("Model tool arguments were incomplete. No tools from this step were run. Send a message to continue.");
    }
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Model tool arguments were invalid. No tools from this step were run.");
    return { id: this.id, name: this.name, input };
  }
}
