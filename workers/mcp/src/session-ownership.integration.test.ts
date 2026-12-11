import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { signSession } from "../../../packages/backend/src/lib/session.js";
import { hasSqlite, sqliteD1 } from "../../../packages/backend/src/lib/sqlite-d1.testutil.js";
import { readAgentSession } from "./session-ownership.js";

// Exercise the actual user-scoped SQL lookup and console-audience check. Dynamic
// imports keep the isolated MCP TypeScript project independent of backend deps.
const routeModule = new URL("../../../packages/backend/src/routes/agent-sessions.ts", import.meta.url).href;
const authModule = new URL("../../../packages/backend/src/lib/auth.ts", import.meta.url).href;
const [{ agentSessionRoutes }, { HttpError }] = await Promise.all([import(routeModule), import(authModule)]);
const app = new Hono<{ Bindings: { DB: D1Database; SESSION_SIGNING_KEY: string } }>();
app.route("/v1", agentSessionRoutes);
app.onError((error, context) => {
  if (error instanceof HttpError) return context.json({ error: error.message }, (error as Error & { status: number }).status as 401);
  return context.json({ error: "Internal server error" }, 500);
});

describe.skipIf(!hasSqlite)("MCP browser ownership through backend SQL (#979)", () => {
  it("reads the owner's UUID, refuses another user or absent record, and preserves console audience", async () => {
    const { db, d1 } = sqliteD1();
    const signing = "a".repeat(64);
    const now = Date.now();
    const sessionId = "12345678-1234-4123-8123-123456789abc";
    for (const [id, login] of [
      [1, "alice"],
      [2, "bob"],
    ] as const) {
      db.prepare("INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)").run(`gh:${id}`, id, login, now);
    }
    db.prepare("INSERT INTO agent_sessions(session_id,user_id,name,created_at,updated_at) VALUES(?,?,?,?,?)").run(
      sessionId,
      "gh:1",
      "Private owner build",
      now,
      now,
    );
    const api = vi.fn(async (url: string, init: RequestInit) => app.request(url, init, { DB: d1, SESSION_SIGNING_KEY: signing }));
    const agent = vi.fn(async () => Response.json({ devStatus: { state: "idle" }, fileCount: 4 }));
    const context = {
      apiBase: "https://api.test",
      agentBase: "https://agent.test",
      apiService: { fetch: api } as unknown as Fetcher,
      agentService: { fetch: agent } as unknown as Fetcher,
      userId: "gh:1",
      token: await signSession("gh:1", signing, { aud: "console" }),
    };
    expect((await readAgentSession(context, sessionId, "status")).error).toBeUndefined();
    expect(agent).toHaveBeenCalledTimes(1);
    const absent = await readAgentSession(context, "87654321-4321-4321-8321-cba987654321", "status");
    const other = await readAgentSession(
      { ...context, userId: "gh:2", token: await signSession("gh:2", signing, { aud: "console" }) },
      sessionId,
      "history",
    );
    expect(absent.error).toContain("No saved session is available to this account");
    expect(other.error).toBe(absent.error);
    expect(other.error).not.toContain("Private owner build");
    const appToken = await signSession("gh:1", signing, { aud: "fixture-app" });
    expect((await readAgentSession({ ...context, token: appToken }, sessionId, "status")).error).toBeTruthy();
    expect(agent).toHaveBeenCalledTimes(1);
    expect(api.mock.calls.every(([_url, init]) => init.method === "GET")).toBe(true);
  });
});
