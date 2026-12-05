import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CfFn, deleteDnsRecords } from "../deprovision";
import { STORE_CONFIG } from "../publish";

// Test the actual deprovision handler by importing the worker and calling
// its fetch() with a mock env + mock external APIs.

function mockEnv() {
  return {
    CF_ACCOUNT_ID: "test-account",
    CF_API_TOKEN: "test-token",
    GITHUB_TOKEN: "ghp_test",
    CI_TOKEN: "ci-test",
    ALLOW_LOCAL_ADMIN_AUTH: "true",
    FAS_ZONE_ID: "fas-zone-123",
    FGS_ZONE_ID: "fgs-zone-456",
    ASSETS: { fetch: () => new Response("asset") },
    DB: {
      batch: vi.fn().mockResolvedValue([]),
      prepare: (sql: string) => ({
        bind: (..._args: unknown[]) => ({
          run: vi.fn().mockResolvedValue({ success: true }),
          all: vi.fn().mockResolvedValue({ results: [] }),
          first: vi.fn().mockResolvedValue(null),
        }),
        all: vi.fn().mockResolvedValue({ results: [] }),
        first: vi.fn().mockResolvedValue(null),
      }),
    },
    CREATORS: {
      list: async () => ({ keys: [] }),
      get: async () => null,
      put: async () => {},
    },
  };
}

describe("deprovision endpoint", () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls: { url: string; method: string }[];

  beforeEach(() => {
    fetchCalls = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method || "GET";
      fetchCalls.push({ url, method });

      // Mock the storefront registry.json (read, then write back without the app)
      if (url.includes("/contents/sites/storefront/registry.json") && method === "GET") {
        return new Response(JSON.stringify({ content: btoa(JSON.stringify({ apps: [{ id: "my-app" }, { id: "other" }] })), sha: "sha1" }));
      }
      if (url.includes("/contents/sites/storefront/registry.json") && method === "PUT") {
        return new Response(JSON.stringify({ content: { sha: "sha2" } }));
      }
      // Mock DNS list
      if (url.includes("/dns_records") && method === "GET") {
        return new Response(JSON.stringify({ success: true, result: [{ id: "dns-rec-1" }] }));
      }
      // Mock DNS delete
      if (url.includes("/dns_records/") && method === "DELETE") {
        return new Response(JSON.stringify({ success: true }));
      }
      // Mock repo delete
      if (url.includes("api.github.com/repos/") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ success: true }));
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function callDeprovision(body: any, env?: any) {
    const { default: worker } = await import("../index.js");
    const request = new Request("https://localhost/api/deprovision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return worker.fetch(request, (env ?? mockEnv()) as any);
  }

  it("returns 400 when id is missing", async () => {
    const res = await callDeprovision({ store: "apps" });
    expect(res.status).toBe(400);
  });

  it("returns 400 when store is missing", async () => {
    const res = await callDeprovision({ id: "my-app" });
    expect(res.status).toBe(400);
  });

  it("runs registry + route + dns steps for apps", async () => {
    const res = await callDeprovision({ id: "my-app", store: "apps" });
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(true);
    expect(data.id).toBe("my-app");

    const stepNames = data.steps.map((s: any) => s.name);
    expect(stepNames).toContain("registry");
    expect(stepNames).toContain("hosting_route");
    expect(stepNames).toContain("dns");
    // No CF Pages step
    expect(stepNames).not.toContain("cf_pages");
    // The registry step runs in-process. The old self-call to the worker's own
    // public /api/unpublish went through CF Access and always came back as a
    // login redirect, so every deprovision reported "Not in registry".
    expect(fetchCalls.find((c) => c.url.includes("/api/unpublish"))).toBeUndefined();
    expect(data.steps.find((s: any) => s.name === "registry")).toMatchObject({ status: "ok" });
    // The `apps` ownership row goes with the route — nothing deleted it before.
    expect(data.steps.find((s: any) => s.name === "hosting_route")).toMatchObject({ status: "ok" });
  });

  it("does NOT call CF Pages API", async () => {
    await callDeprovision({ id: "my-app", store: "apps" });
    const pagesCall = fetchCalls.find((c) => c.url.includes("/pages/projects"));
    expect(pagesCall).toBeUndefined();
  });

  it("deletes D1 route with correct domain for apps", async () => {
    const env = mockEnv();
    const bindSpy = vi
      .fn()
      .mockReturnValue({ run: vi.fn().mockResolvedValue({ success: true }), first: vi.fn().mockResolvedValue({ n: 0 }) });
    const prepareSpy = vi.fn().mockReturnValue({ bind: bindSpy });
    env.DB.prepare = prepareSpy as any;

    await callDeprovision({ id: "my-app", store: "apps" }, env);

    // Find the DELETE FROM routes call
    const deleteCall = prepareSpy.mock.calls.find((c: any[]) => typeof c[0] === "string" && c[0].includes("DELETE FROM routes"));
    expect(deleteCall).toBeDefined();
    expect(bindSpy).toHaveBeenCalledWith("my-app", "freeappstore.online");
    const appsDelete = prepareSpy.mock.calls.find((c: any[]) => typeof c[0] === "string" && c[0].includes("DELETE FROM apps"));
    expect(appsDelete).toBeDefined();
    expect(bindSpy).toHaveBeenCalledWith("my-app");
  });

  it("deletes DNS records using correct zone for apps", async () => {
    await callDeprovision({ id: "my-app", store: "apps" });
    const dnsListCall = fetchCalls.find((c) => c.url.includes("/dns_records") && c.url.includes("fas-zone-123") && c.method === "GET");
    expect(dnsListCall).toBeDefined();
    expect(dnsListCall!.url).toContain("my-app.freeappstore.online");
  });

  it("rejects games store (moved to freegamestore-admin), same as publish", async () => {
    const res = await callDeprovision({ id: "chess", store: "games" });
    expect(res.status).toBe(500);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(false);
    expect(data.steps[0].name).toBe("validation");
    expect(fetchCalls.find((c) => c.url.includes("fgs-zone-456"))).toBeUndefined();
  });

  it("deletes repo when deleteRepo=true", async () => {
    const res = await callDeprovision({ id: "my-app", store: "apps", deleteRepo: true });
    const data = (await res.json()) as any;
    const stepNames = data.steps.map((s: any) => s.name);
    expect(stepNames).toContain("delete_repo");

    const repoCall = fetchCalls.find((c) => c.url.includes("api.github.com/repos/freeappstore-online/my-app") && c.method === "DELETE");
    expect(repoCall).toBeDefined();
  });

  it("does NOT delete repo when deleteRepo is not set", async () => {
    const res = await callDeprovision({ id: "my-app", store: "apps" });
    const data = (await res.json()) as any;
    const stepNames = data.steps.map((s: any) => s.name);
    expect(stepNames).not.toContain("delete_repo");
  });
});

// #283: the DNS step reported success without checking the results.
describe("deleteDnsRecords", () => {
  const env = { FAS_ZONE_ID: "z1" } as never;
  const fakeCf =
    (
      deleteRes: Record<string, unknown>,
      listRes: Record<string, unknown> = { success: true, result: [{ id: "r1" }, { id: "r2" }] },
    ): CfFn =>
    async (_path, method) =>
      method === "DELETE" ? deleteRes : listRes;

  it("is ok when every record is deleted (or already gone)", async () => {
    expect(await deleteDnsRecords(fakeCf({ success: true }), env, "timer", STORE_CONFIG.apps)).toMatchObject({
      status: "ok",
      detail: "2 record(s) deleted",
    });
    expect((await deleteDnsRecords(fakeCf({ success: false, __status: 404 }), env, "timer", STORE_CONFIG.apps)).status).toBe("ok");
  });

  it("fails, with Cloudflare's error, when a delete fails", async () => {
    const step = await deleteDnsRecords(
      fakeCf({ success: false, __status: 403, errors: [{ message: "Authentication error" }] }),
      env,
      "timer",
      STORE_CONFIG.apps,
    );
    expect(step.status).toBe("fail");
    expect(step.detail).toContain("0/2 record(s) deleted");
    expect(step.detail).toContain("Authentication error");
  });

  it("fails when listing the records fails, instead of reporting 0 deleted", async () => {
    const step = await deleteDnsRecords(
      fakeCf({ success: true }, { success: false, __status: 500, errors: [{ message: "Internal" }] }),
      env,
      "timer",
      STORE_CONFIG.apps,
    );
    expect(step).toMatchObject({ status: "fail" });
    expect(step.detail).toContain("Internal");
  });
});
