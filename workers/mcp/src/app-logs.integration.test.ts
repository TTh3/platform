import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../../../packages/backend/src/lib/session.js";
import { hasSqlite, sqliteD1 } from "../../../packages/backend/src/lib/sqlite-d1.testutil.js";

// Capture the callbacks actually registered by init(), rather than testing a
// parallel formatter that the live tool might never call.
const tools = vi.hoisted(() => new Map<string, (input: any) => Promise<any>>());
vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, _config: unknown, callback: (input: any) => Promise<any>) {
      tools.set(name, callback);
    }
  },
}));
vi.mock("agents/mcp", () => ({
  McpAgent: class {
    env: any;
    props: any;
    static serve() {
      return {};
    }
  },
}));
vi.mock("@cloudflare/workers-oauth-provider", () => ({ default: class {} }));
vi.mock("./auth-handler.js", () => ({ AuthHandler: {} }));

import { FasMcpAgent } from "./index.js";

// Exercise the production log route, authorization and SQL, without importing
// unrelated backend routes or requiring their packages to be built in MCP CI.
// Resolve these runtime modules by URL so the isolated MCP TypeScript project
// does not compile backend routes against that package's absent node_modules.
const logRouteModule = new URL("../../../packages/backend/src/routes/logs.ts", import.meta.url).href;
const authModule = new URL("../../../packages/backend/src/lib/auth.ts", import.meta.url).href;
const [{ logsRoutes }, { HttpError }] = await Promise.all([import(logRouteModule), import(authModule)]);
const app = new Hono<{ Bindings: { DB: D1Database; SESSION_SIGNING_KEY: string } }>();
app.route("/v1", logsRoutes);
app.onError((error, context) => {
  if (error instanceof HttpError) return context.json({ error: error.message }, (error as Error & { status: number }).status as 401);
  return context.json({ error: "Internal server error" }, 500);
});

afterEach(() => {
  vi.unstubAllGlobals();
  tools.clear();
});

describe.skipIf(!hasSqlite)("registered app_logs through backend SQL read", () => {
  it("returns complete structured events, stable continuation, provenance and legacy previews within the wire budget", async () => {
    const { db, d1 } = sqliteD1();
    const signing = "a".repeat(64);
    const now = Date.now();
    db.prepare("INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)").run("gh:1", 1, "alice", now);
    db.prepare("INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)").run("gh:2", 2, "bob", now);
    db.prepare("INSERT INTO apps(id,owner_login,created_at) VALUES(?,?,?)").run("chordbook", "alice", now);
    const token = await signSession("gh:1", signing, { aud: "console" });
    const insert = db.prepare(`INSERT INTO app_logs(app_id,user_id,ts,level,category,message,data,ingested_at,provenance)
      VALUES('chordbook','gh:1',?,'info','app','synthetic event',?,?,'client')`);
    const content = "🧪safe".repeat(500);
    for (let i = 0; i < 12; i++) insert.run(now + i, JSON.stringify({ content, ordinal: i }), now);
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        seen.push(String(url));
        return app.request(String(url), init, { DB: d1, SESSION_SIGNING_KEY: signing });
      }),
    );
    const agent = new FasMcpAgent({} as DurableObjectState, {} as never);
    Object.assign(agent, { env: { API_BASE: "https://api.example.test" }, props: { token } });
    await agent.init();
    const call = tools.get("app_logs")!;
    const first = await call({ app_id: "chordbook", structured: true, limit: 500 });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent.logs.length).toBeGreaterThan(0);
    expect(first.structuredContent.logs[0].data.content).toBe(content);
    expect(first.structuredContent.logs[0].provenance).toBe("client");
    expect(first.structuredContent.page.hasMore).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(first)).length).toBeLessThan(64 * 1024);
    const initialIds = first.structuredContent.logs.map((row: any) => row.id);
    insert.run(now + 20, "{}", now);
    const next = await call({ app_id: "chordbook", cursor: first.structuredContent.page.nextCursor });
    expect(next.structuredContent.logs.every((row: any) => row.id < Math.min(...initialIds))).toBe(true);
    expect(next.structuredContent.page.hasMore).toBe(false);
    expect(first.structuredContent.logs.length + next.structuredContent.logs.length).toBe(12);
    expect(next.structuredContent.coverage.retentionDays).toBe(7);
    expect(seen.at(-1)).toContain("structured=1");
    const legacy = await call({ app_id: "chordbook", limit: 2 });
    expect(legacy.structuredContent).toBeUndefined();
    expect(legacy.content[0].text).toContain("Logs for **chordbook**");
    Object.assign(agent, { props: { token: await signSession("gh:2", signing, { aud: "console" }) } });
    const denied = await call({ app_id: "chordbook", structured: true });
    expect(denied.isError).toBe(true);
    expect(denied.structuredContent).toBeUndefined();
  });
});
