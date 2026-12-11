import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { patchAgentFiles, registerWorkspacePatchTool } from "./workspace-patch.js";

const sid = "12345678-1234-4123-8123-123456789abc";
const input = { session_id: sid, revision: "a".repeat(64), files: { "web/src/App.tsx": "private reviewed code" } };
const context = {
  apiBase: "https://api.test",
  agentBase: "https://agent.test",
  userId: "gh:owner",
  token: "private-token",
  safety: { env: {}, scopes: ["runtime", "write"] },
};
const binding = (fetcher: ReturnType<typeof vi.fn>) => ({ fetch: fetcher }) as unknown as Fetcher;
afterEach(() => vi.unstubAllGlobals());

describe("deterministic MCP workspace patch", () => {
  it.each([{ scopes: [] }, { scopes: ["read"] }, { scopes: ["runtime"] }, { scopes: ["write"] }])(
    "requires both runtime and write before any network for $scopes",
    async ({ scopes }) => {
      const fetcher = vi.fn();
      vi.stubGlobal("fetch", fetcher);
      expect((await patchAgentFiles({ ...context, safety: { env: {}, scopes } }, input)).isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("honors read-only mode before ownership or source dispatch", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect((await patchAgentFiles({ ...context, safety: { ...context.safety, readOnly: true } }, input)).isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([null, { id: "someone-elses-id" }])("refuses missing/cross-account saved session %j without touching the DO", async (session) => {
    const api = vi.fn(async () => Response.json({ session }));
    const agent = vi.fn();
    expect((await patchAgentFiles({ ...context, apiService: binding(api), agentService: binding(agent) }, input)).isError).toBe(true);
    expect(agent).not.toHaveBeenCalled();
  });
  it("forwards exact reviewed bytes with original identity after backend ownership and exposes only revision/path summary", async () => {
    const order: string[] = [];
    const api = vi.fn(async (_url: string, init: RequestInit) => {
      order.push("owner");
      expect(init.method).toBe("GET");
      return Response.json({ session: { id: sid } });
    });
    const agent = vi.fn(async (url: string, init: RequestInit) => {
      order.push("patch");
      expect(url).toBe(`https://agent.test/session/${sid}/workspace/files`);
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer private-token");
      expect(init.redirect).toBe("manual");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({ expectedRevision: input.revision, files: input.files });
      return Response.json({ changedPaths: ["web/src/App.tsx"], revision: "b".repeat(64), ignoredSource: "never echo" });
    });
    const result = await patchAgentFiles({ ...context, apiService: binding(api), agentService: binding(agent) }, input);
    expect(order).toEqual(["owner", "patch"]);
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ changedPaths: ["web/src/App.tsx"], revision: "b".repeat(64) });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(JSON.stringify(result)).not.toContain("never echo");
  });
  it.each([400, 401, 403, 409, 413, 500])("handles agent HTTP %s without echoing its body or retrying a write", async (status) => {
    const api = vi.fn(async () => Response.json({ session: { id: sid } }));
    const agent = vi.fn(async () => new Response("private-code private-token", { status }));
    const result = await patchAgentFiles({ ...context, apiService: binding(api), agentService: binding(agent) }, input);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private-code");
    expect(agent).toHaveBeenCalledOnce();
  });
  it("registers the actual tool callback and routes a no-change result", async () => {
    let callback: ((input: any) => Promise<any>) | undefined;
    const server = {
      registerTool: vi.fn((name, config, handler) => {
        expect(name).toBe("agent_patch_files");
        expect(config.annotations.readOnlyHint).toBe(false);
        callback = handler;
      }),
    };
    const fetcher = vi.fn(async (url: string) =>
      url.includes("/v1/") ? Response.json({ session: { id: sid } }) : Response.json({ changedPaths: [], revision: input.revision }),
    );
    vi.stubGlobal("fetch", fetcher);
    registerWorkspacePatchTool(server as unknown as McpServer, () => context);
    expect((await callback!(input)).isError).not.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
