import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ALICE = { Authorization: "Bearer alice-session" };
const BOB = { Authorization: "Bearer bob-session" };
const stub = (id: string) => env.SESSION.get(env.SESSION.idFromName(id));
const call = (id: string, route: string, init: RequestInit = {}) => exports.default.fetch(new Request(`https://agent.freeappstore.online/session/${id}/${route}`, init));
const patch = (id: string, expectedRevision: string, files: Record<string, string | null>, headers = ALICE) => call(id, "workspace/files", { method: "POST", headers, body: JSON.stringify({ expectedRevision, files }) });
const source = async (id: string) => (await call(id, "workspace", { headers: ALICE })).json<{ files: Record<string, string>; revision: string }>();

describe("owner-only source patches on real Durable Object storage (#983)", () => {
  it("never creates a missing workspace and requires the real existing owner", async () => {
    const id = `patch-absent-${crypto.randomUUID().slice(0, 8)}`;
    expect((await patch(id, "0".repeat(64), { "web/src/App.tsx": "new" })).status).toBe(404);
    expect(await runInDurableObject(stub(id), (_instance, state) => state.storage.get("session"))).toBeUndefined();
    const snapshot = await source(id);
    expect((await call(id, "workspace/files", { method: "POST", body: JSON.stringify({ expectedRevision: snapshot.revision, files: { "web/src/App.tsx": "new" } }) })).status).toBe(401);
    expect((await patch(id, snapshot.revision, { "web/src/App.tsx": "new" }, BOB)).status).toBe(403);
    expect((await source(id)).revision).toBe(snapshot.revision);
  });

  it("atomically patches reviewed source, survives eviction, preserves identity/history, and rejects stale or unchanged writes", async () => {
    const id = `patch-save-${crypto.randomUUID().slice(0, 8)}`;
    const before = await source(id);
    const storedBefore = await runInDurableObject(stub(id), (_instance, state) => state.storage.get<Record<string, unknown>>("session"));
    const updated = await patch(id, before.revision, { "web/src/App.tsx": "reviewed-source", "web/src/data/saved.test.mjs": "export {};" });
    expect(updated.status).toBe(200); expect(updated.headers.get("cache-control")).toBe("no-store");
    const result = await updated.json<{ revision: string; changedPaths: string[] }>();
    expect(Object.keys(result).sort()).toEqual(["changedPaths", "revision"]);
    expect(result.changedPaths).toEqual(["web/src/App.tsx", "web/src/data/saved.test.mjs"]);
    expect(JSON.stringify(result)).not.toContain("reviewed-source");
    await evictDurableObject(stub(id));
    expect((await source(id)).files["web/src/App.tsx"]).toBe("reviewed-source");
    const storedAfter = await runInDurableObject(stub(id), (_instance, state) => state.storage.get<Record<string, unknown>>("session"));
    for (const field of ["messages", "appId", "appName", "ownerId", "sessionId", "baselineFiles"]) expect(storedAfter?.[field]).toEqual(storedBefore?.[field]);
    expect((await patch(id, before.revision, { "web/src/App.tsx": "stale-overwrite" })).status).toBe(409);
    const noChange = await patch(id, result.revision, { "web/src/App.tsx": "reviewed-source", "web/src/missing.ts": null });
    expect(await noChange.json()).toEqual({ changedPaths: [], revision: result.revision });
  });

  it("does not clear or modify a pending saved turn, including one with an expired heartbeat", async () => {
    const id = `patch-pending-${crypto.randomUUID().slice(0, 8)}`;
    const before = await source(id);
    const filesBefore = await runInDurableObject(stub(id), async (_instance, state) => (await state.storage.get<{ files: Record<string, string> }>("session"))?.files);
    await runInDurableObject(stub(id), (_instance, state) => state.storage.put("pendingTurn", { turnId: "saved-turn", heartbeat: 0 }));
    expect((await patch(id, before.revision, { "web/src/App.tsx": "wrong" })).status).toBe(409);
    expect(await runInDurableObject(stub(id), (_instance, state) => state.storage.get("pendingTurn"))).toEqual({ turnId: "saved-turn", heartbeat: 0 });
    const files = await runInDurableObject(stub(id), async (_instance, state) => (await state.storage.get<{ files: Record<string, string> }>("session"))?.files);
    expect(files).toEqual(filesBefore);
    await runInDurableObject(stub(id), (_instance, state) => state.storage.delete("pendingTurn"));
  });

  it("allows exactly one competing patch for the same revision and refuses privileged source paths", async () => {
    const id = `patch-race-${crypto.randomUUID().slice(0, 8)}`;
    const before = await source(id);
    for (const path of [".github/workflows/deploy.yml", "web/.env", "credentials.json", "scripts/deploy.ts"]) expect((await patch(id, before.revision, { [path]: "bad" })).status).toBe(400);
    const responses = await Promise.all(["first", "second"].map((text) => patch(id, before.revision, { "web/src/App.tsx": text })));
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(["first", "second"]).toContain((await source(id)).files["web/src/App.tsx"]);
  });
});
