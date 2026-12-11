import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ALICE = { Authorization: "Bearer alice-session" };
const call = (id: string, route: string, headers: Record<string, string> = ALICE) => exports.default.fetch(new Request(`https://agent.freeappstore.online/session/${id}/${route}`, { headers }));

describe("owner-only diagnostic reads in the real session Worker (#982)", () => {
  it("does not bind unknown sessions and refuses missing authorization or another owner", async () => {
    const id = `diagnostic-${crypto.randomUUID().slice(0, 8)}`;
    expect((await call(id, "diagnostics", {})).status).toBe(401);
    expect((await call(id, "diagnostics", { Authorization: "Bearer forged" })).status).toBe(401);
    expect((await call(id, "diagnostics")).status).toBe(404);
    const stored = () => runInDurableObject(env.SESSION.get(env.SESSION.idFromName(id)), (_instance, state) => state.storage.get("session"));
    expect(await stored()).toBeUndefined();
    expect((await call(id, "status")).status).toBe(200);
    expect((await call(id, "diagnostics", {})).status).toBe(401);
    expect((await call(id, "diagnostics", { Authorization: "Bearer bob-session" })).status).toBe(403);
  });

  it("returns safe actionable check evidence and preserves a stale pending turn without running an alarm", async () => {
    const id = `diagnostic-${crypto.randomUUID().slice(0, 8)}`;
    await call(id, "status");
    await runInDurableObject(env.SESSION.get(env.SESSION.idFromName(id)), async (instance, state) => {
      const session = await state.storage.get<any>("session");
      session.messages = [
        { role: "assistant", content: "private prompt", toolCalls: [{ id: "compliance-one", name: "run_compliance_check", input: { source: "private source body" } }] },
        { role: "tool_result", content: "", toolResults: [{ id: "compliance-one", content: "Compliance: 0 pass, 1 fail\n\nFAIL: Brand fonts — Missing Manrope, Bearer sensitive-value" }] },
      ];
      session.errors = [{ source: "agent-stream", timestamp: "2026-12-11T00:00:00.000Z", message: "Model response interrupted (anthropic/response-limit) private provider body" }];
      await state.storage.put("session", session);
      (instance as any).session = null; // Reactivate from the seeded persisted evidence.
      await state.storage.put("pendingTurn", { turnId: "retained-turn", phase: "main", loopIndex: 4, retries: 1, heartbeat: 1000, startedAt: 500, aiConfig: { apiKey: "sk-private-12345678901234567890" }, message: "private prompt", prepared: { systemPrompt: "private system prompt" } });
      await state.storage.deleteAlarm();
    });
    const response = await call(id, "diagnostics");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const data = await response.json<any>();
    expect(data.turn).toMatchObject({ active: true, phase: "main", loopIndex: 4, heartbeatStale: true });
    expect(data.steps.items[0]).toMatchObject({ name: "run_compliance_check", phase: "failed", checkEvidence: "legacy_report" });
    expect(data.steps.items[0].checks[0]).toMatchObject({ code: "fonts", status: "fail", remediation: "Include Manrope and Fraunces in web/src/index.css." });
    expect(data.errors[0]).toMatchObject({ code: "provider_response_limit", provider: "anthropic" });
    expect(data.preview.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(data)).not.toMatch(/sensitive-value|private prompt|private source|private system|sk-private|private provider/);
    const status = await (await call(id, "status")).json<any>();
    expect(status.diagnostics.turn.heartbeatStale).toBe(true);
    const after = await runInDurableObject(env.SESSION.get(env.SESSION.idFromName(id)), async (_instance, state) => ({ pending: await state.storage.get<any>("pendingTurn"), alarm: await state.storage.getAlarm() }));
    expect(after.pending.loopIndex).toBe(4);
    expect(after.pending.aiConfig.apiKey).toBe("sk-private-12345678901234567890");
    expect(after.alarm).toBeNull();
  });
});
