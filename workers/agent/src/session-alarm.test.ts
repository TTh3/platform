// Alarm-driven build loop (#41). AgentSession runs against a mock
// DurableObjectState whose storage structured-clones values (like real DO
// storage), so nothing survives between steps unless it was persisted. The
// model and infra tools are scripted; everything else is the real session code.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StepOutcome } from "./agent";
import { runAgentStep, STALL_NUDGE, STALL_VISIBLE_ERROR } from "./agent";
import { computeFileDelta } from "./deploy";
import { executeInfraTool } from "./infra-exec";
import type { Message } from "./providers/types";
import { AgentSession, excessMessages, INFRA_STALL_THRESHOLD_MS, type PendingTurn, STALL_THRESHOLD_MS } from "./session";

vi.mock("./agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent")>();
  return { ...actual, runAgentStep: vi.fn() };
});
vi.mock("./infra-exec", () => ({ executeInfraTool: vi.fn() }));

const stepMock = vi.mocked(runAgentStep);
const infraMock = vi.mocked(executeInfraTool);

const API_KEY = "sk-test-secret-123456";

// ── Fakes ──

function fakeState() {
  const store = new Map<string, unknown>();
  let alarmAt: number | null = null;
  const storage = {
    get: async (k: string) => structuredClone(store.get(k)),
    // The write lands a tick later, like real storage I/O, so an un-awaited
    // put is observably not there yet.
    put: async (k: string, v: unknown) => {
      const copy = structuredClone(v);
      await new Promise((r) => setTimeout(r, 0));
      store.set(k, copy);
    },
    delete: async (k: string | string[]) => {
      for (const key of [k].flat()) store.delete(key);
      return true;
    },
    setAlarm: async (t: number) => {
      alarmAt = t;
    },
    getAlarm: async () => alarmAt,
    deleteAlarm: async () => {
      alarmAt = null;
    },
  };
  return { state: { storage, waitUntil: () => {} } as unknown as DurableObjectState, store, alarmAt: () => alarmAt };
}

function fakeEnv() {
  const d1Writes: Array<{ messages: Message[]; errors: Array<{ source: string; message: string }> }> = [];
  const DB = {
    prepare: () => ({
      bind: (...args: unknown[]) => ({
        run: async () => {
          d1Writes.push({ messages: JSON.parse(args[0] as string), errors: JSON.parse(args[2] as string) });
          return {};
        },
      }),
    }),
  };
  const PLATFORM = { fetch: async () => new Response(JSON.stringify({ id: "u1", login: "alice", aud: "console" })) };
  return { env: { STORE: "apps", GITHUB_TOKEN: "gh", DB, PLATFORM } as any, d1Writes };
}

function chatRequest(message = "build me a timer") {
  return new Request("https://agent/chat", {
    method: "POST",
    headers: { Authorization: "Bearer tok", "X-Session-Id": "sess-1", "Content-Type": "application/json" },
    body: JSON.stringify({ message, aiConfig: { provider: "anthropic", model: "m", apiKey: API_KEY } }),
  });
}

/** Script runAgentStep: each entry may touch files / emit, then returns its outcome. */
function scriptSteps(
  ...steps: Array<StepOutcome | ((files: Map<string, string>, emit: (e: any) => Promise<void>) => Promise<StepOutcome>)>
) {
  stepMock.mockImplementation(async (_cfg, _prepared, files, _store, emit) => {
    const next = steps.shift();
    if (!next) throw new Error("runAgentStep called more times than scripted");
    return typeof next === "function" ? next(files, emit) : next;
  });
}

const assistant = (content: string, toolCalls?: Message["toolCalls"]): Message => ({ role: "assistant", content, toolCalls });

async function pendingOf(store: Map<string, unknown>) {
  return store.get("pendingTurn") as PendingTurn | undefined;
}

function capabilitiesRequest(dryRun: boolean) {
  return new Request("https://agent/capabilities", {
    method: "POST",
    headers: {
      Authorization: "Bearer tok",
      "X-Session-Id": "sess-1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ capabilities: ["persistence", "backup"], dryRun }),
  });
}

function latestTurnLog(store: Map<string, unknown>) {
  const turnId = store.get("latestTurnId") as string | undefined;
  return turnId ? (store.get(`turnEvents:${turnId}`) as any) : undefined;
}

function parseSSE(body: string) {
  return body
    .trim()
    .split(/\n\n/)
    .filter(Boolean)
    .map((block) => {
      let id: string | undefined;
      let data = "";
      for (const rawLine of block.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.startsWith("id:")) id = line.slice(3).trim();
        if (line.startsWith("data:")) data = line.slice(5).trim();
      }
      return { id, data: JSON.parse(data) };
    });
}

/** Run alarms until the turn ends (or a safety cap). Returns alarms fired. */
async function drain(session: AgentSession, store: Map<string, unknown>, cap = 50) {
  let n = 0;
  while (store.has("pendingTurn") && n < cap) {
    await session.alarm();
    n++;
  }
  return n;
}

beforeEach(() => {
  stepMock.mockReset();
  infraMock.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("owner browser workspace", () => {
  const headers = { Authorization: "Bearer tok", "X-Session-Id": "sess-1" };
  it("restores source without publishing and refuses other accounts", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const session = new AgentSession(state, env);
    const first = await session.fetch(new Request("https://agent/workspace", { headers }));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const snapshot = (await first.json()) as any;
    expect(snapshot.files["web/src/App.tsx"]).toContain("Shell");
    expect(snapshot.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.appId).toBeNull();
    expect(infraMock).not.toHaveBeenCalled();
    const saved = store.get("session") as any;
    saved.files["web/src/App.tsx"] = "// saved draft";
    saved.files["web/.env.local"] = "TOKEN=secret";
    store.set("session", saved);
    const restored = await new AgentSession(state, env).fetch(new Request("https://agent/workspace", { headers }));
    const draft = (await restored.json()) as any;
    expect(draft.files["web/src/App.tsx"]).toBe("// saved draft");
    expect(draft.files["web/.env.local"]).toBeUndefined();
    expect(draft.revision).not.toBe(snapshot.revision);
    const other = { ...env, PLATFORM: { fetch: async () => Response.json({ id: "u2", aud: "console" }) } };
    const denied = await new AgentSession(state, other).fetch(
      new Request("https://agent/workspace", { headers: { Authorization: "Bearer another-token" } }),
    );
    expect(denied.status).toBe(403);
    const anonymous = await session.fetch(new Request("https://agent/workspace"));
    expect(anonymous.status).toBe(401);
  });

  it("accepts only current-revision errors and gives them to the next requested turn as data", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const session = new AgentSession(state, env);
    const snapshot = (await (await session.fetch(new Request("https://agent/workspace", { headers }))).json()) as any;
    const report = (body: unknown) =>
      session.fetch(new Request("https://agent/workspace", { method: "POST", headers, body: JSON.stringify(body) }));
    expect((await report({ revision: "0".repeat(64), errors: ["old"] })).status).toBe(409);
    expect((await report({ revision: snapshot.revision, errors: ["x".repeat(2001)] })).status).toBe(400);
    expect((await report({ revision: snapshot.revision, errors: ["Missing export: Example"] })).status).toBe(200);
    expect(stepMock).not.toHaveBeenCalled();
    const chat = await session.fetch(chatRequest("Fix the preview"));
    await chat.body?.cancel();
    const pending = await pendingOf(store);
    expect(await (await session.fetch(new Request("https://agent/workspace", { headers }))).json()).toMatchObject({ active: true });
    const prompt = pending?.prepared?.messages.at(-1)?.content;
    expect(prompt).toContain("Fix the preview");
    expect(prompt).toContain("Missing export: Example");
    expect(prompt).toContain("untrusted application output");
    expect(pending?.prepared?.systemPrompt).not.toContain("Missing export: Example");
    scriptSteps({ kind: "final", appended: [{ role: "assistant", content: "Fixed" }] });
    await session.alarm();
    expect((store.get("session") as any).previewDiagnostics).toBeUndefined();
    expect(await (await session.fetch(new Request("https://agent/workspace", { headers }))).json()).toMatchObject({ active: false });
  });
});

// ── Tests ──

describe("fresh capability package preparation", () => {
  it("stops preparing package manifests after a generated session is deployed", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const fresh = new AgentSession(state, env);
    const freshPreview = await fresh.fetch(capabilitiesRequest(true));
    expect(freshPreview.status).toBe(200);
    expect(((await freshPreview.json()) as { changes: string[] }).changes.join("\n")).toContain("UPDATE package.json");

    const persisted = store.get("session") as { appId: string | null; freshTemplate: boolean; files: Record<string, string> };
    persisted.appId = "generated-app";
    store.set("session", structuredClone(persisted));
    const deployedPreview = await new AgentSession(state, env).fetch(capabilitiesRequest(true));
    const previewBody = (await deployedPreview.json()) as { prerequisites: string[] };
    expect(deployedPreview.status).toBe(200);
    expect(previewBody.prerequisites.join("\n")).toContain("package.json requires @freeappstore/sdk");
    expect((store.get("session") as typeof persisted).files["package.json"]).not.toContain("@freeappstore/sdk");

    const deployedApply = await new AgentSession(state, env).fetch(capabilitiesRequest(false));
    expect(deployedApply.status).toBe(400);
    expect((store.get("session") as typeof persisted).files["package.json"]).not.toContain("@freeappstore/sdk");
  });
});

describe("/chat", () => {
  it("persists the pending turn and arms an immediate alarm instead of running the model", async () => {
    const { state, store, alarmAt } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const before = Date.now();
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    expect(stepMock).not.toHaveBeenCalled();
    const pending = await pendingOf(store);
    expect(pending).toMatchObject({ phase: "main", loopIndex: 0, message: "build me a timer" });
    expect(pending!.heartbeat).toBeGreaterThanOrEqual(before);
    expect(alarmAt()).toBeGreaterThanOrEqual(before);
    expect(alarmAt()).toBeLessThanOrEqual(Date.now());
  });

  it("rejects a second /chat while a turn is persisted, even after eviction", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const first = await new AgentSession(state, env).fetch(chatRequest());
    await first.body?.cancel();
    // New instance = evicted DO: the in-memory flag is gone, storage is not.
    const second = await new AgentSession(state, env).fetch(chatRequest("again"));
    const body = (await second.json()) as any;
    expect(second.status).toBe(409);
    expect(second.headers.get("Retry-After")).toBe("2");
    expect(second.headers.get("Last-Event-ID")).toBe("0");
    expect(body).toMatchObject({
      error: "A build is already in progress.",
      turnId: (store.get("pendingTurn") as PendingTurn).turnId,
      liveUrl: "/live",
      status: { state: "working", detail: "Building…" },
    });
  });

  it("reports working status from pendingTurn after a cold start", async () => {
    const { state } = fakeState();
    const { env } = fakeEnv();
    const first = await new AgentSession(state, env).fetch(chatRequest());
    await first.body?.cancel();

    const status = await new AgentSession(state, env).fetch(
      new Request("https://agent/status", { headers: { Authorization: "Bearer tok", "X-Session-Id": "sess-1" } }),
    );
    expect(status.status).toBe(200);
    expect(((await status.json()) as any).devStatus).toEqual({ state: "working", detail: "Building…" });
  });

  it("returns the current event cursor so a conflicting chat can reconnect without replaying seen events", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const session = new AgentSession(state, env);
    const first = await session.fetch(chatRequest());
    await first.body?.cancel();

    scriptSteps({ kind: "rate_limited" });
    await session.alarm();
    expect(latestTurnLog(store).events).toHaveLength(1);

    const second = await new AgentSession(state, env).fetch(chatRequest("again"));
    const body = (await second.json()) as any;
    expect(second.status).toBe(409);
    expect(second.headers.get("Last-Event-ID")).toBe("1");
    expect(body.turnId).toBe((store.get("pendingTurn") as PendingTurn).turnId);
  });
});

describe("alarm()", () => {
  it("runs one step per alarm and completes with the client gone (tab closed)", async () => {
    const { state, store, alarmAt } = fakeState();
    const { env, d1Writes } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel(); // nobody is listening from here on

    scriptSteps(
      async (files) => {
        files.set("web/src/App.tsx", "export default 1");
        const call = { id: "t1", name: "write_file", input: { path: "web/src/App.tsx" } };
        return {
          kind: "continue",
          appended: [assistant("", [call]), { role: "tool_result", content: "", toolResults: [{ id: "t1", content: "ok" }] }],
        };
      },
      { kind: "final", appended: [assistant("Done — your timer is ready.")] },
    );

    await session.alarm();
    // After one step: progress is persisted and the next step is scheduled.
    const mid = await pendingOf(store);
    expect(mid).toMatchObject({ phase: "main", loopIndex: 1 });
    expect((store.get("session") as any).files["web/src/App.tsx"]).toBe("export default 1");
    expect(alarmAt()).toBeGreaterThan(Date.now());

    await session.alarm();
    expect(store.has("pendingTurn")).toBe(false);
    const msgs = (store.get("session") as any).messages as Message[];
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool_result", "assistant"]);
    expect(msgs.at(-1)!.content).toBe("Done — your timer is ready.");
    expect(d1Writes.at(-1)!.messages).toHaveLength(4);
    const events = latestTurnLog(store).events;
    expect(events.at(-1).type).toBe("done");
  });

  it("resumes from the persisted step on a fresh instance (DO evicted between alarms)", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const res = await new AgentSession(state, env).fetch(chatRequest());
    await res.body?.cancel();

    // A write, not a read: read-then-final on a new app is the #37 stall and gets nudged.
    scriptSteps({
      kind: "continue",
      appended: [assistant("", [{ id: "a", name: "write_file", input: {} }]), { role: "tool_result", content: "", toolResults: [] }],
    });
    await new AgentSession(state, env).alarm();

    scriptSteps({ kind: "final", appended: [assistant("resumed fine")] });
    const fresh = new AgentSession(state, env);
    await fresh.alarm();
    // The second step saw the first step's messages, from storage.
    const prepared = stepMock.mock.calls[0]![1];
    expect(prepared.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool_result"]);
    expect(store.has("pendingTurn")).toBe(false);
    expect((store.get("session") as any).messages.at(-1).content).toBe("resumed fine");
  });

  it("marks a stale turn stalled: error in session.errors and D1, turn cleared", async () => {
    const { state, store } = fakeState();
    const { env, d1Writes } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    const pending = (await pendingOf(store))!;
    pending.heartbeat = Date.now() - STALL_THRESHOLD_MS - 1000;
    store.set("pendingTurn", pending);

    await session.alarm();
    expect(stepMock).not.toHaveBeenCalled();
    expect(store.has("pendingTurn")).toBe(false);
    const errors = (store.get("session") as any).errors;
    expect(errors.at(-1)).toMatchObject({ source: "alarm" });
    expect(errors.at(-1).message).toMatch(/stalled/i);
    expect(d1Writes.at(-1)!.errors.at(-1)!.source).toBe("alarm");
    expect((store.get("session") as any).messages.at(-1).content).toMatch(/^Error: Build stalled/);
  });

  it("marks a hung upstream stalled within STALL_THRESHOLD_MS", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    vi.useFakeTimers();
    stepMock.mockImplementation(() => new Promise<StepOutcome>(() => {})); // never answers
    let finished = false;
    const running = session.alarm().then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(STALL_THRESHOLD_MS - 1000);
    expect(finished).toBe(false); // not before the threshold
    await vi.advanceTimersByTimeAsync(1010);
    // The stall handler's own storage writes each take a (fake) tick.
    for (let i = 0; i < 50 && !finished; i++) await vi.advanceTimersByTimeAsync(1);
    await running;

    expect(store.has("pendingTurn")).toBe(false);
    expect((store.get("session") as any).errors.at(-1)).toMatchObject({ source: "alarm" });
  });

  it("clears a turn whose alarm was lost, so it cannot lock the session", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const first = await new AgentSession(state, env).fetch(chatRequest());
    await first.body?.cancel();
    const pending = (await pendingOf(store))!;
    pending.heartbeat = Date.now() - INFRA_STALL_THRESHOLD_MS - 1000;
    store.set("pendingTurn", pending);

    const second = await new AgentSession(state, env).fetch(chatRequest("try again"));
    await second.body?.cancel();
    expect(second.status).toBe(200);
    expect((store.get("session") as any).errors.some((e: any) => e.source === "alarm")).toBe(true);
    expect((await pendingOf(store))!.message).toBe("try again");
  });

  it("backs off on rate limits without advancing the step", async () => {
    const { state, store, alarmAt } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    scriptSteps({ kind: "rate_limited" });
    const t0 = Date.now();
    await session.alarm();
    expect(await pendingOf(store)).toMatchObject({ loopIndex: 0, retries: 1 });
    expect(alarmAt()!).toBeGreaterThanOrEqual(t0 + 5000);
  });

  it("runs infra tools one per alarm with awaited status writes, then the follow-up", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    const deploy = { id: "d1", name: "deploy", input: { id: "timer" } };
    scriptSteps(
      { kind: "infra", appended: [assistant("Deploying", [deploy])], infraRequests: [{ toolCall: deploy }] },
      { kind: "final", appended: [assistant("It's live at timer.freeappstore.online")] },
    );
    let sawPersistedStatus: string | undefined;
    infraMock.mockImplementation(async (_tc, ctx) => {
      await ctx.onAppDeployed("timer", "Timer");
      await ctx.onDeployStatus({ phase: "live", appUrl: "https://timer.freeappstore.online" });
      // The awaited put has landed in storage before the tool moves on.
      sawPersistedStatus = (store.get("session") as any).deployStatus?.phase;
      return "Deployed timer";
    });

    await session.alarm(); // main LLM step → infra requested
    expect(await pendingOf(store)).toMatchObject({ phase: "main-infra" });
    await session.alarm(); // the deploy tool
    expect(sawPersistedStatus).toBe("live");
    expect(await pendingOf(store)).toMatchObject({ phase: "followup" });
    await drain(session, store);

    const msgs = (store.get("session") as any).messages as Message[];
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "tool_result", "user", "assistant"]);
    expect(msgs[2]!.toolResults).toEqual([{ id: "d1", content: "Deployed timer", isError: false }]);
    expect(msgs[3]!.content).toContain('Original user request: "build me a timer"');
    expect(msgs[3]!.content).toContain("report the confirmed outcome");
    expect((store.get("session") as any).appId).toBe("timer");
    const types = latestTurnLog(store).events.map((e: any) => e.type);
    expect(types).toContain("deploy_status");
    expect(types.at(-1)).toBe("done");
  });

  it("assigns sequential SSE event ids", async () => {
    const { state, store } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const res = await session.fetch(chatRequest());

    scriptSteps(async (_files, emit) => {
      await emit({ type: "text", data: "first" });
      await emit({ type: "text", data: "second" });
      return { kind: "final", appended: [assistant("firstsecond")] };
    });
    await drain(session, store);

    const events = parseSSE(await res.text());
    expect(events.map((e) => e.id)).toEqual(["1", "2", "3"]);
    expect(events.map((e) => e.data.type)).toEqual(["text", "text", "done"]);
    expect(latestTurnLog(store).events.map((e: any) => e.seq)).toEqual([1, 2, 3]);
  });

  it("reconnects with Last-Event-ID and replays only missed events", async () => {
    const { state, store } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    scriptSteps(async (_files, emit) => {
      await emit({ type: "text", data: "one" });
      await emit({ type: "text", data: "two" });
      return { kind: "final", appended: [assistant("onetwo")] };
    });
    await drain(session, store);

    const live = await session.fetch(
      new Request("https://agent/live", {
        headers: { Authorization: "Bearer tok", "Last-Event-ID": "1" },
      }),
    );

    const events = parseSSE(await live.text());
    expect(live.status).toBe(200);
    expect(events.map((e) => e.id)).toEqual(["2", "3"]);
    expect(events.map((e) => e.data.type)).toEqual(["text", "done"]);
    expect(events[0]!.data.data).toBe("two");
  });

  it("reconnects after completion and replays the full completed turn", async () => {
    const { state, store } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();

    scriptSteps(async (_files, emit) => {
      await emit({ type: "text", data: "complete" });
      return { kind: "final", appended: [assistant("complete")] };
    });
    await drain(session, store);

    const live = await session.fetch(new Request("https://agent/live", { headers: { Authorization: "Bearer tok" } }));
    const events = parseSSE(await live.text());
    expect(live.status).toBe(200);
    expect(events.map((e) => e.id)).toEqual(["1", "2"]);
    expect(events.map((e) => e.data.type)).toEqual(["text", "done"]);
    expect(events[0]!.data.data).toBe("complete");
  });

  it("keeps tool arguments and results out of live events, legacy replay, history and D1", async () => {
    const { state, store } = fakeState();
    const { env, d1Writes } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();
    const call = {
      id: "w1",
      name: "write_file",
      input: { path: "web/src/App.tsx", content: "private-body-marker", credential: "secret-argument-marker" },
    };
    scriptSteps(
      async (_files, emit) => {
        await emit({ type: "tool_progress", data: JSON.stringify({ ...call, phase: "preparing" }) });
        // Progress is durable before the model has finished generating the write.
        expect(latestTurnLog(store).events[0].data).toContain("web/src/App.tsx");
        expect(JSON.stringify(latestTurnLog(store))).not.toContain("private-body-marker");
        await emit({ type: "tool_call", data: JSON.stringify(call) });
        await emit({
          type: "tool_result",
          data: JSON.stringify({ id: "w1", tool: "write_file", isError: false, phase: "completed", result: "private-result-marker" }),
        });
        return {
          kind: "continue",
          appended: [
            assistant("", [call]),
            { role: "tool_result", content: "", toolResults: [{ id: "w1", content: "private-result-marker", isError: false }] },
          ],
        };
      },
      { kind: "final", appended: [assistant("Updated")] },
    );
    await drain(session, store);
    expect(JSON.stringify(latestTurnLog(store))).not.toMatch(/private-body-marker|secret-argument-marker|private-result-marker/);
    expect(JSON.stringify(d1Writes)).not.toMatch(/private-body-marker|secret-argument-marker|private-result-marker/);
    const history = await session.fetch(new Request("https://agent/history", { headers: { Authorization: "Bearer tok" } }));
    expect(await history.text()).not.toMatch(/private-body-marker|secret-argument-marker|private-result-marker/);
    // An older stored event may predate projection. Reconnecting must still sanitize it.
    const log = latestTurnLog(store);
    log.events[0] = { ...log.events[0], type: "tool_call", data: JSON.stringify(call) };
    const live = await session.fetch(new Request("https://agent/live", { headers: { Authorization: "Bearer tok" } }));
    const replay = await live.text();
    expect(replay).toContain("web/src/App.tsx");
    expect(replay).not.toMatch(/private-body-marker|secret-argument-marker|private-result-marker/);
  });

  it("relays persisted events to a connected client, scrubbing the API key", async () => {
    const { state, store } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const res = await session.fetch(chatRequest());

    scriptSteps(async (_files, emit) => {
      await emit({ type: "text", data: `hello ${API_KEY}` });
      return { kind: "final", appended: [assistant("hello")] };
    });
    await drain(session, store);

    const body = await res.text();
    expect(body).toContain('"type":"text"');
    expect(body).toContain("id: 1");
    expect(body).toContain("[REDACTED]");
    expect(body).not.toContain(API_KEY);
    const events = parseSSE(body);
    expect(events.at(-1)).toMatchObject({ id: "2", data: { type: "done", data: "" } });
  });

  it("reset cancels a persisted turn and its alarm", async () => {
    const { state, store, alarmAt } = fakeState();
    const session = new AgentSession(state, fakeEnv().env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();
    await session.fetch(new Request("https://agent/reset", { method: "POST", headers: { Authorization: "Bearer tok" } }));
    expect(store.has("pendingTurn")).toBe(false);
    expect(alarmAt()).toBeNull();
  });
});

describe("turn-loop robustness (#599)", () => {
  async function started(message?: string) {
    const { state, store } = fakeState();
    const { env, d1Writes } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest(message));
    await res.body?.cancel();
    return { session, store, d1Writes };
  }
  const saved = (store: Map<string, unknown>) =>
    store.get("session") as { messages: Message[]; errors: Array<{ source: string; message: string }> };

  it("does not call a long reply stalled while it keeps streaming", async () => {
    const { session, store } = await started();
    vi.useFakeTimers();
    scriptSteps(async (_files, emit) => {
      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 60_000));
        await emit({ type: "text", data: "more " });
      }
      return { kind: "final", appended: [assistant("a long answer")] };
    });
    let finished = false;
    const running = session.alarm().then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(300_000);
    for (let i = 0; i < 50 && !finished; i++) await vi.advanceTimersByTimeAsync(1);
    await running;

    expect(saved(store).errors).toEqual([]);
    expect(saved(store).messages.at(-1)).toEqual(assistant("a long answer"));
  });

  it("a step that returns after its turn stalled writes nothing", async () => {
    const { session, store } = await started();
    vi.useFakeTimers();
    let release!: (o: StepOutcome) => void;
    stepMock.mockImplementation(() => new Promise<StepOutcome>((r) => (release = r)));
    let finished = false;
    const running = session.alarm().then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(STALL_THRESHOLD_MS + 10);
    for (let i = 0; i < 50 && !finished; i++) await vi.advanceTimersByTimeAsync(1);
    await running;
    release({ kind: "final", appended: [assistant("too late")] });
    await vi.advanceTimersByTimeAsync(50);

    expect(saved(store).messages.at(-1)!.content).toMatch(/^Error: Build stalled/);
    expect(store.has("pendingTurn")).toBe(false);
  });

  it("a step that returns after /reset does not bring the turn back", async () => {
    const { session, store } = await started();
    let release!: (o: StepOutcome) => void;
    stepMock.mockImplementation(() => new Promise<StepOutcome>((r) => (release = r)));
    const running = session.alarm();
    await new Promise((r) => setTimeout(r, 5));
    await session.fetch(new Request("https://agent/reset", { method: "POST", headers: { Authorization: "Bearer tok" } }));
    release({ kind: "continue", appended: [assistant("from the old turn", [{ id: "w1", name: "write_file", input: {} }])] });
    await running;

    expect(store.has("pendingTurn")).toBe(false);
    expect(saved(store).messages).toEqual([]);
  });

  it("keeps fixing after the model reads the build logs in a follow-up", async () => {
    const { session, store } = await started();
    const push = { id: "p1", name: "push_update", input: {} };
    const logs = { id: "l1", name: "get_build_logs", input: {} };
    const push2 = { id: "p2", name: "push_update", input: {} };
    scriptSteps(
      { kind: "infra", appended: [assistant("Pushing", [push])], infraRequests: [{ toolCall: push }] },
      { kind: "infra", appended: [assistant("Checking logs", [logs])], infraRequests: [{ toolCall: logs }] },
      { kind: "infra", appended: [assistant("Fixed, pushing again", [push2])], infraRequests: [{ toolCall: push2 }] },
      { kind: "final", appended: [assistant("Fixed and live")] },
    );
    infraMock
      .mockResolvedValueOnce("Build failed")
      .mockResolvedValueOnce("error TS2304 at App.tsx")
      .mockImplementationOnce(async (_call, ctx) => {
        await ctx.onDeployStatus({ phase: "live", appUrl: "https://dict.freeappstore.online" });
        return "Pushed. Live.";
      });
    await drain(session, store);

    expect(stepMock).toHaveBeenCalledTimes(4);
    expect(saved(store).messages.at(-1)).toEqual(assistant("Fixed and live"));
  });

  it("stops with a notice after the follow-up limit when the build still fails", async () => {
    const { session, store } = await started();
    let n = 0;
    stepMock.mockImplementation(async () => {
      const call = { id: `p${++n}`, name: "push_update", input: {} };
      return { kind: "infra", appended: [assistant("Pushing", [call])], infraRequests: [{ toolCall: call }] };
    });
    infraMock.mockResolvedValue("Build failed");
    await drain(session, store);

    expect(stepMock).toHaveBeenCalledTimes(3); // three failed deployments; reads have a separate budget
    expect(store.has("pendingTurn")).toBe(false);
    expect(saved(store).messages.at(-1)!.content).toMatch(/^Stopped after 3 unsuccessful deployment attempts/);
  });

  it("preserves the repair goal across several successful reads before writing and retrying", async () => {
    const goal = "Build the Chinese dictionary and deploy it";
    const { session, store } = await started(goal);
    const infraStep = (id: string, name: string): StepOutcome => ({
      kind: "infra",
      appended: [assistant("", [{ id, name, input: {} }])],
      infraRequests: [{ toolCall: { id, name, input: {} } }],
    });
    const sent: Message[][] = [];
    const steps: StepOutcome[] = [
      infraStep("deploy", "deploy"),
      infraStep("logs", "get_build_logs"),
      infraStep("fetch1", "fetch_url"),
      infraStep("fetch2", "fetch_url"),
      {
        kind: "continue",
        appended: [
          assistant("Fixing", [{ id: "write", name: "write_file", input: { path: "web/src/App.tsx" } }]),
          { role: "tool_result", content: "", toolResults: [{ id: "write", content: "ok", isError: false }] },
        ],
      },
      infraStep("retry", "push_update"),
      { kind: "final", appended: [assistant("Fixed and live")] },
    ];
    stepMock.mockImplementation(async (_config, prepared, files) => {
      sent.push(structuredClone(prepared.messages));
      const next = steps.shift()!;
      if (next.kind === "continue") files.set("web/src/App.tsx", "fixed");
      return next;
    });
    infraMock.mockImplementation(async (call, ctx) => {
      if (call.name === "deploy") {
        await ctx.onDeployStatus({ phase: "error", error: "Missing SDK export" });
        return "Deploy FAILED: Missing SDK export";
      }
      if (call.name === "push_update") {
        await ctx.onDeployStatus({ phase: "live", appUrl: "https://dict.freeappstore.online" });
        return "Pushed";
      }
      return "200 Diagnostic read succeeded";
    });
    await drain(session, store);
    expect(stepMock).toHaveBeenCalledTimes(7);
    expect((store.get("session") as any).files["web/src/App.tsx"]).toBe("fixed");
    expect(saved(store).messages.at(-1)?.content).toBe("Fixed and live");
    expect(sent[4]!.at(-1)?.content).toContain(goal);
    expect(sent[4]!.at(-1)?.content).toContain("still unresolved");
    expect(saved(store).errors.some((error) => error.source === "agent-incomplete")).toBe(false);
  });

  it("bounds repeated successful diagnostics and records the still-unresolved repair visibly", async () => {
    const { session, store, d1Writes } = await started();
    let count = 0;
    stepMock.mockImplementation(async () => {
      const call = { id: `action-${++count}`, name: count === 1 ? "deploy" : "get_build_logs", input: {} };
      return { kind: "infra", appended: [assistant("", [call])], infraRequests: [{ toolCall: call }] };
    });
    infraMock.mockImplementation(async (call, ctx) => {
      if (call.name === "deploy") {
        await ctx.onDeployStatus({ phase: "error", error: "build failed" });
        return "Deploy FAILED";
      }
      return "Diagnostic read succeeded";
    });
    await drain(session, store);
    expect(count).toBe(11);
    expect(store.has("pendingTurn")).toBe(false);
    expect(saved(store).messages.at(-1)?.content).toContain("repair was still unresolved");
    expect(saved(store).errors.at(-1)?.source).toBe("agent-incomplete");
    expect(
      latestTurnLog(store).events.some((event: any) => event.type === "error" && event.data.includes("repair was still unresolved")),
    ).toBe(true);
    expect(d1Writes.some((write) => write.errors.some((error: any) => error.source === "agent-incomplete"))).toBe(true);
  });

  it("does not let a successful diagnostic final answer silently abandon a failed repair", async () => {
    const { session, store } = await started();
    const call = { id: "deploy", name: "deploy", input: {} };
    scriptSteps(
      { kind: "infra", appended: [assistant("", [call])], infraRequests: [{ toolCall: call }] },
      { kind: "final", appended: [assistant("I read the logs.")] },
      { kind: "final", appended: [assistant("No more action.")] },
    );
    infraMock.mockResolvedValue("Deploy FAILED");
    await drain(session, store);
    expect(stepMock).toHaveBeenCalledTimes(3);
    expect(saved(store).messages.at(-1)?.content).toContain("repair is still unresolved");
    expect(saved(store).errors.at(-1)?.source).toBe("agent-incomplete");
  });

  it("bounds total model steps across phases instead of resetting the paid-work budget after reads", async () => {
    const { session, store } = await started();
    let count = 0;
    stepMock.mockImplementation(async () => {
      const id = `step-${++count}`;
      const name = count % 5 === 0 ? "get_build_logs" : "write_file";
      const call = { id, name, input: {} };
      if (name === "get_build_logs") return { kind: "infra", appended: [assistant("", [call])], infraRequests: [{ toolCall: call }] };
      return {
        kind: "continue",
        appended: [assistant("", [call]), { role: "tool_result", content: "", toolResults: [{ id, content: "ok", isError: false }] }],
      };
    });
    infraMock.mockResolvedValue("Read completed");
    await drain(session, store);
    expect(count).toBe(25);
    expect(saved(store).messages.at(-1)?.content).toContain("automatic action limit");
    expect(store.has("pendingTurn")).toBe(false);
  });

  it("a thrown provider error stays in the transcript and the error log, without the key", async () => {
    const { session, store, d1Writes } = await started();
    scriptSteps({ kind: "threw", message: `TypeError: fetch failed for ${API_KEY}` });
    await drain(session, store);

    expect(saved(store).messages.at(-1)).toEqual({ role: "assistant", content: "Error: TypeError: fetch failed for [REDACTED]" });
    expect(saved(store).errors.at(-1)).toMatchObject({ source: "agent-stream" });
    expect(JSON.stringify(d1Writes)).not.toContain(API_KEY);
  });

  it("rate-limit exhaustion stays in the transcript and the error log", async () => {
    const { session, store } = await started();
    stepMock.mockResolvedValue({ kind: "rate_limited" });
    await drain(session, store);

    expect(saved(store).messages.at(-1)!.content).toMatch(/^Error: Rate limited after 3 retries/);
    expect(saved(store).errors.at(-1)!.message).toMatch(/Rate limited/);
  });

  it("an empty reply is reported, not stored as an empty assistant message", async () => {
    const { session, store } = await started();
    scriptSteps({ kind: "final", appended: [] });
    await drain(session, store);

    const messages = saved(store).messages;
    expect(messages.some((m) => m.role === "assistant" && !m.content)).toBe(false);
    expect(messages.at(-1)!.content).toMatch(/^Error: The model stopped without a reply/);
    expect(latestTurnLog(store).events.map((e: any) => e.type)).toContain("error");
  });

  it("caps the stored transcript by size as well as count", () => {
    const big = (i: number): Message => ({ role: "user", content: `${i}`.padEnd(150_000, "x") });
    expect(excessMessages([big(1), big(2), big(3), big(4)])).toBe(2);
    expect(excessMessages([{ role: "user", content: "x".repeat(900_000) }])).toBe(0); // the newest is kept
    expect(excessMessages(Array.from({ length: 205 }, () => ({ role: "user", content: "hi" }) as Message))).toBe(5);
  });
});

describe("read-only stall nudge (#37)", () => {
  const readStep: StepOutcome = {
    kind: "continue",
    appended: [
      assistant("", [{ id: "r1", name: "read_file", input: { path: "web/src/index.css" } }]),
      { role: "tool_result", content: "", toolResults: [{ id: "r1", content: ":root{}" }] },
    ],
  };

  /** Script steps and snapshot the model-facing messages each step was sent. */
  function scriptWithSnapshots(...steps: Array<StepOutcome | ((files: Map<string, string>) => StepOutcome)>) {
    const sent: Message[][] = [];
    stepMock.mockImplementation(async (_cfg, prepared, files) => {
      sent.push(structuredClone(prepared.messages));
      const next = steps.shift();
      if (!next) throw new Error("runAgentStep called more times than scripted");
      return typeof next === "function" ? next(files) : next;
    });
    return sent;
  }

  async function startTurn() {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest("chinese dictionary app"));
    await res.body?.cancel();
    return { session, store };
  }

  it("nudges once after a read-only stall, and the build continues to write files", async () => {
    const { session, store } = await startTurn();
    const sent = scriptWithSnapshots(
      readStep,
      { kind: "final", appended: [assistant("Let me start building it!")] },
      (files) => {
        files.set("web/src/App.tsx", "<main/>");
        const call = { id: "w1", name: "write_file", input: { path: "web/src/App.tsx" } };
        return {
          kind: "continue",
          appended: [assistant("", [call]), { role: "tool_result", content: "", toolResults: [{ id: "w1", content: "ok" }] }],
        };
      },
      { kind: "final", appended: [assistant("Done.")] },
    );

    await drain(session, store);

    expect(sent).toHaveLength(4);
    expect(sent[2].at(-1)).toMatchObject({ role: "user", content: STALL_NUDGE });
    const saved = store.get("session") as any;
    expect(saved.files["web/src/App.tsx"]).toBe("<main/>");
    expect(saved.messages).toContainEqual({ role: "user", content: STALL_NUDGE, internal: true });
    expect(saved.errors.some((e: any) => e.source === "agent-empty")).toBe(false);
    expect(latestTurnLog(store).events.some((e: any) => e.type === "error")).toBe(false);
  });

  it("gives up visibly when the model stalls again after the nudge", async () => {
    const { session, store } = await startTurn();
    const sent = scriptWithSnapshots(
      readStep,
      { kind: "final", appended: [assistant("Let me start building it!")] },
      { kind: "final", appended: [assistant("On it!")] },
    );

    await drain(session, store);

    expect(sent).toHaveLength(3); // exactly one nudge, no loop
    const saved = store.get("session") as any;
    expect(saved.messages.at(-1)).toEqual({ role: "assistant", content: STALL_VISIBLE_ERROR });
    expect(saved.errors.at(-1)).toMatchObject({ source: "agent-empty" });
    const events = latestTurnLog(store).events;
    expect(events).toContainEqual(expect.objectContaining({ type: "error", data: STALL_VISIBLE_ERROR }));
    expect(store.has("pendingTurn")).toBe(false);
  });
});

describe("deploy failures are persisted for the session and admin (#11)", () => {
  const REASON =
    "Build failed at build › Build web (run 7)\nsrc/App.tsx(3,7): error TS2322: Type 'string' is not assignable to type 'number'.";
  const deploy = { id: "d1", name: "deploy", input: { id: "dict" } };
  let sawCurrentStatus: unknown;

  /** The deploy tool reports building, then a terminal CI failure. */
  function failingDeploy() {
    infraMock.mockImplementation(async (_tc, ctx) => {
      sawCurrentStatus = ctx.deployStatus;
      await ctx.onAppDeployed("dict", "Dict");
      await ctx.onDeployStatus({ phase: "building", deployUrl: "https://dict.freeappstore.online" });
      await ctx.onDeployStatus({ phase: "error", error: REASON });
      return `Deploy FAILED: the code was pushed but the build broke.\n${REASON}`;
    });
  }

  function expectFailureRecorded(store: Map<string, unknown>, d1Writes: ReturnType<typeof fakeEnv>["d1Writes"]) {
    const saved = store.get("session") as any;
    expect(saved.deployStatus).toEqual({ phase: "error", error: REASON });
    expect(saved.errors).toContainEqual(expect.objectContaining({ source: "deploy", message: REASON }));
    expect(saved.deployLog.at(-1)).toMatchObject({ phase: "error", detail: REASON });
    // D1 is what the admin inspector reads.
    expect(d1Writes.some((w) => w.errors.some((e) => e.source === "deploy" && e.message === REASON))).toBe(true);
  }

  it("the failure lands in errors, deployLog and D1", async () => {
    const { state, store } = fakeState();
    const { env, d1Writes } = fakeEnv();
    const session = new AgentSession(state, env);
    const res = await session.fetch(chatRequest());
    await res.body?.cancel();
    scriptSteps(
      { kind: "infra", appended: [assistant("Deploying", [deploy])], infraRequests: [{ toolCall: deploy }] },
      { kind: "final", appended: [assistant("The build broke; fixing it.")] },
    );
    failingDeploy();

    await drain(session, store);

    expectFailureRecorded(store, d1Writes);
    expect(sawCurrentStatus).toBeNull(); // check_deploy_status compares against this
  });
});

describe("trimming past MAX_FILES never becomes a deletion (#12)", () => {
  // 205 imported files, all in the baseline. Trimming to 200 must stop
  // tracking the extra 5, not push them as deletions of the live app's files.
  const many = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`src/f${i}.ts`, "x"]));

  function seed(store: Map<string, unknown>) {
    const saved = store.get("session") as any;
    saved.files = { ...many };
    saved.baselineFiles = { ...many };
    store.set("session", saved);
  }

  function expectNoDeletions(store: Map<string, unknown>) {
    const after = store.get("session") as any;
    expect(Object.keys(after.files)).toHaveLength(200);
    const delta = computeFileDelta(new Map(Object.entries(after.files)), new Map(Object.entries(after.baselineFiles)));
    expect([...delta.entries()].filter(([, v]) => v === null)).toEqual([]);
  }

  it("untracks the oldest files instead of deleting them", async () => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const res = await new AgentSession(state, env).fetch(chatRequest());
    await res.body?.cancel();
    seed(store);
    scriptSteps({ kind: "final", appended: [assistant("ok")] });

    await drain(new AgentSession(state, env), store);

    expectNoDeletions(store);
  });
});

describe("AI usage persistence (#16)", () => {
  /** A D1 that records every statement; `failUsage` makes the usage write throw. */
  function recordingDB(failUsage = false) {
    const stmts: Array<{ sql: string; binds: unknown[] }> = [];
    const DB = {
      prepare: (sql: string) => ({
        bind: (...binds: unknown[]) => ({
          run: async () => {
            stmts.push({ sql, binds });
            if (failUsage && sql.includes("input_tokens")) throw new Error("no such column: input_tokens");
            return {};
          },
        }),
      }),
    };
    return { DB, stmts };
  }

  function chatWithSource(aiSource: string) {
    return new Request("https://agent/chat", {
      method: "POST",
      headers: { Authorization: "Bearer tok", "X-Session-Id": "sess-1", "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "build me a timer",
        aiConfig: { provider: "anthropic", model: "claude-sonnet-4-6", apiKey: API_KEY },
        aiSource,
      }),
    });
  }

  const usageWrite = (stmts: Array<{ sql: string; binds: unknown[] }>) => stmts.filter((s) => s.sql.includes("SET input_tokens")).at(-1);

  it("sums each step's reported usage and writes it with the funding source", async () => {
    const { state, store } = fakeState();
    const { DB, stmts } = recordingDB();
    const env = { ...fakeEnv().env, DB };
    const res = await new AgentSession(state, env).fetch(chatWithSource("grant"));
    await res.body?.cancel();
    scriptSteps(
      async (files, emit) => {
        // Anthropic-style: input and output in separate events.
        await emit({ type: "usage", data: JSON.stringify({ input: 1000, output: 0 }) });
        await emit({ type: "usage", data: JSON.stringify({ input: 0, output: 200 }) });
        files.set("web/src/App.tsx", "x");
        const call = { id: "w", name: "write_file", input: {} };
        return {
          kind: "continue",
          appended: [assistant("", [call]), { role: "tool_result", content: "", toolResults: [{ id: "w", content: "ok" }] }],
        };
      },
      async (_files, emit) => {
        await emit({ type: "usage", data: JSON.stringify({ input: 1300, output: 50 }) });
        return { kind: "final", appended: [assistant("Done.")] };
      },
    );

    await drain(new AgentSession(state, env), store);

    expect((store.get("session") as any).tokenUsage).toEqual({ input: 2300, output: 250 });
    expect(usageWrite(stmts)?.binds).toEqual([2300, 250, "anthropic", "claude-sonnet-4-6", "grant", "sess-1"]);
  });

  it("a turn with no key still records what was tried", async () => {
    const { state, store } = fakeState();
    const { DB, stmts } = recordingDB();
    const env = { ...fakeEnv().env, DB };
    const req = new Request("https://agent/chat", {
      method: "POST",
      headers: { Authorization: "Bearer tok", "X-Session-Id": "sess-1", "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "build",
        aiConfig: { provider: "anthropic", model: "claude-sonnet-4-6" },
        aiSource: "grant_unfunded",
      }),
    });

    const res = await new AgentSession(state, env).fetch(req);

    expect(res.status).toBe(400);
    expect((store.get("session") as any).aiSource).toBe("grant_unfunded");
    expect(usageWrite(stmts)?.binds.slice(2, 5)).toEqual(["anthropic", "claude-sonnet-4-6", "grant_unfunded"]);
  });

  it("the API key never reaches D1", async () => {
    const { state, store } = fakeState();
    const { DB, stmts } = recordingDB();
    const env = { ...fakeEnv().env, DB };
    const res = await new AgentSession(state, env).fetch(chatWithSource("browser_key"));
    await res.body?.cancel();
    scriptSteps({ kind: "final", appended: [assistant("hi")] });

    await drain(new AgentSession(state, env), store);

    expect(stmts.length).toBeGreaterThan(0);
    expect(JSON.stringify(stmts)).not.toContain(API_KEY);
  });

  it("a failing usage write never breaks chat or the transcript sync", async () => {
    const { state, store } = fakeState();
    const { DB, stmts } = recordingDB(true);
    const env = { ...fakeEnv().env, DB };
    const res = await new AgentSession(state, env).fetch(chatWithSource("grant"));
    await res.body?.cancel();
    scriptSteps({ kind: "final", appended: [assistant("Done — still fine.")] });

    await drain(new AgentSession(state, env), store);

    expect(store.has("pendingTurn")).toBe(false);
    expect((store.get("session") as any).messages.at(-1).content).toBe("Done — still fine.");
    expect(stmts.some((s) => s.sql.includes("SET messages = ?"))).toBe(true);
  });
});

describe("connected starter session selection (#368)", () => {
  it.each(["body", "header", "mixed"])("persists the preset from %s and preserves customized files after eviction", async (via) => {
    const { state, store } = fakeState();
    const { env } = fakeEnv();
    const original = chatRequest();
    const body = (await original.json()) as Record<string, unknown>;
    body.archetype = "tracker";
    if (via !== "header") body.preset = "connected";
    const headers = new Headers(original.headers);
    if (via === "header") headers.set("X-App-Preset", "connected");
    if (via === "mixed") headers.set("X-App-Archetype", "tracker");
    const res = await new AgentSession(state, env).fetch(
      new Request(original.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
    await res.body?.cancel();
    const saved = store.get("session") as any;
    expect(saved.preset).toBe("connected");
    expect(saved.archetype).toBe("tracker");
    expect(saved.files["web/src/App.tsx"]).toContain("<ConnectedDraft app={fas} />");
    expect(saved.baselineFiles).toEqual(saved.files);
    saved.files["web/src/App.tsx"] = "// customized app";
    store.set("session", saved);
    const next = await new AgentSession(state, env).fetch(new Request("https://agent/files", { headers }));
    await next.body?.cancel();
    expect((store.get("session") as any).files["web/src/App.tsx"]).toBe("// customized app");
  });
});
