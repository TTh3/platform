import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APP_DATA_TABLES,
  archiveRepo,
  type CfFn,
  type DeprovisionEnv,
  deleteHostRoute,
  deleteRepo,
  handleDeprovision,
  removeRegistryEntry,
} from "./deprovision";
import { type GhFn, STORE_CONFIG } from "./publish";

const config = STORE_CONFIG.apps;
// node:sqlite (Node 22.13+) applies the backend migrations for the coverage check.
const sqlite = await import("node:sqlite").catch(() => null);

interface StmtCapture {
  sql: string;
  binds: unknown[];
}

function fakeDB(opts?: { shouldThrow?: boolean; capture?: StmtCapture[]; readingCount?: number }) {
  const makeStmt = (sql: string) => {
    const stmt: StmtCapture & { bind: (...a: unknown[]) => unknown; first: () => Promise<{ n: number }> } = {
      sql: sql.replace(/\s+/g, " ").trim(),
      binds: [],
      first: async () => ({ n: opts?.readingCount ?? 0 }),
      bind: (...args: unknown[]) => {
        stmt.binds = args;
        return stmt;
      },
    };
    return stmt;
  };
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: StmtCapture[]) => {
      if (opts?.shouldThrow) throw new Error("D1 constraint error");
      opts?.capture?.push(...stmts.map((s) => ({ sql: s.sql, binds: s.binds })));
      return stmts.map(() => ({ meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
}

function fakeR2(keys: string[]) {
  const deleted: string[] = [];
  return {
    deleted,
    bucket: {
      list: async () => ({ objects: keys.map((key) => ({ key })), truncated: false }),
      delete: async (ks: string[]) => {
        deleted.push(...ks);
      },
    } as unknown as R2Bucket,
  };
}

function baseEnv(overrides?: Partial<DeprovisionEnv>): DeprovisionEnv {
  return {
    CF_ACCOUNT_ID: "acc",
    CF_API_TOKEN: "cf",
    GITHUB_TOKEN: "gh",
    FAS_ZONE_ID: "zone-fas",
    DB: fakeDB(),
    BACKEND_FAS: undefined,
    ADMIN_PROVISION_TOKEN: undefined,
    ...overrides,
  };
}

function registryFile(apps: { id: string }[]) {
  return { content: btoa(JSON.stringify({ apps })), sha: "sha1" };
}

/** GitHub mock: serves registry.json, records PUTs and DELETEs. */
function fakeGh(opts: { apps: { id: string }[]; putStatus?: number[]; deleteStatus?: number; archiveStatus?: number }) {
  const puts: any[] = [];
  const deletes: string[] = [];
  const archives: { path: string; body: unknown }[] = [];
  const putStatuses = [...(opts.putStatus ?? [200])];
  const gh: GhFn = async (path, method = "GET", body) => {
    if (path.endsWith("/contents/sites/storefront/registry.json") && method === "GET") return registryFile(opts.apps);
    if (path.endsWith("/contents/sites/storefront/registry.json") && method === "PUT") {
      puts.push(body);
      const status = putStatuses.shift() ?? 200;
      return status === 200 ? { content: {}, __status: 200 } : { message: "conflict", __status: status };
    }
    if (method === "PATCH") {
      archives.push({ path, body });
      const status = opts.archiveStatus ?? 200;
      return status === 200 ? { __status: 200, archived: true } : { __status: status, message: `status ${status}` };
    }
    if (method === "DELETE") {
      deletes.push(path);
      const status = opts.deleteStatus ?? 204;
      return status === 204 ? { __status: 204, __empty: true } : { __status: status, message: `status ${status}` };
    }
    throw new Error(`unexpected gh call ${method} ${path}`);
  };
  return { gh, puts, deletes, archives };
}

const noDns: CfFn = async () => ({ result: [] });

describe("removeRegistryEntry", () => {
  it("removes the entry and PUTs the rest back", async () => {
    const { gh, puts } = fakeGh({ apps: [{ id: "keep" }, { id: "gone" }] });
    const step = await removeRegistryEntry(gh, "gone", config);
    expect(step.status).toBe("ok");
    expect(puts).toHaveLength(1);
    const written = JSON.parse(atob(puts[0].content));
    expect(written.apps.map((a: any) => a.id)).toEqual(["keep"]);
    expect(puts[0].sha).toBe("sha1");
  });

  it("skips when the id is not listed", async () => {
    const { gh, puts } = fakeGh({ apps: [{ id: "keep" }] });
    const step = await removeRegistryEntry(gh, "gone", config);
    expect(step.status).toBe("skip");
    expect(puts).toHaveLength(0);
  });

  it("fails when registry.json cannot be read", async () => {
    const gh: GhFn = async () => ({ message: "Not Found", __status: 404 });
    const step = await removeRegistryEntry(gh, "gone", config, { wait: async () => {} });
    expect(step.status).toBe("fail");
  });

  it("registry read: retries on transient 404 then succeeds", async () => {
    let reads = 0;
    const waits: number[] = [];
    const gh: GhFn = async (_path, method = "GET") => {
      if (method === "GET") {
        reads++;
        return reads === 1 ? { __status: 404, message: "Not Found" } : registryFile([{ id: "gone" }]);
      }
      return { content: { sha: "new" }, __status: 200 };
    };

    const step = await removeRegistryEntry(gh, "gone", config, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    expect(step.status).toBe("ok");
    expect(reads).toBe(2);
    expect(waits).toEqual([1_000]);
  });

  it("registry read: retries on 5xx then succeeds", async () => {
    let reads = 0;
    const waits: number[] = [];
    const gh: GhFn = async (_path, method = "GET") => {
      if (method === "GET") {
        reads++;
        return reads === 1 ? { __status: 503, message: "Service Unavailable" } : registryFile([{ id: "gone" }]);
      }
      return { content: { sha: "new" }, __status: 200 };
    };

    const step = await removeRegistryEntry(gh, "gone", config, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    expect(step.status).toBe("ok");
    expect(reads).toBe(2);
    expect(waits).toEqual([1_000]);
  });

  it("registry read: fails with diagnostic HTTP status after max retries", async () => {
    let reads = 0;
    const waits: number[] = [];
    const gh: GhFn = async () => {
      reads++;
      return { __status: 503, message: "Service Unavailable" };
    };

    const step = await removeRegistryEntry(gh, "gone", config, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    expect(step).toMatchObject({
      name: "registry",
      status: "fail",
      detail: "Could not read registry.json (HTTP 503: Service Unavailable)",
    });
    expect(reads).toBe(4);
    expect(waits).toEqual([1_000, 2_000, 4_000]);
  });

  it("registry read: does not retry a non-transient 422", async () => {
    let reads = 0;
    const waits: number[] = [];
    const gh: GhFn = async () => {
      reads++;
      return { __status: 422, message: "Validation Failed" };
    };

    const step = await removeRegistryEntry(gh, "gone", config, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    expect(step.detail).toBe("Could not read registry.json (HTTP 422: Validation Failed)");
    expect(reads).toBe(1);
    expect(waits).toEqual([]);
  });

  it("retries once on 409", async () => {
    const { gh, puts } = fakeGh({ apps: [{ id: "gone" }], putStatus: [409, 200] });
    const step = await removeRegistryEntry(gh, "gone", config);
    expect(step.status).toBe("ok");
    expect(puts).toHaveLength(2);
  });
});

describe("deleteHostRoute", () => {
  it("removes human audio through the backend before dropping its object index", async () => {
    const capture: StmtCapture[] = [];
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const step = await deleteHostRoute(
      baseEnv({
        DB: fakeDB({ capture, readingCount: 2 }),
        ADMIN_PROVISION_TOKEN: "internal-test-token",
        BACKEND_FAS: {
          fetch: async (url: string, init?: RequestInit) => {
            expect(capture).toHaveLength(0);
            requests.push({ url, init });
            return Response.json({ ok: true });
          },
        } as Fetcher,
      }),
      "poetry",
      config,
    );
    expect(step.status).toBe("ok");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://backend/v1/internal/apps/poetry/human-readings/cleanup");
    expect(requests[0]?.init?.method).toBe("POST");
    expect(new Headers(requests[0]?.init?.headers).get("X-Internal-Token")).toBe("internal-test-token");
    expect(capture.some((s) => s.sql === "DELETE FROM human_readings WHERE app_id = ?1")).toBe(true);
    expect(capture.some((s) => s.sql === "DELETE FROM human_reading_items WHERE app_id = ?1")).toBe(true);
  });

  it("keeps the app rows if the audio cleanup is unavailable or fails", async () => {
    for (const failure of ["missing-binding", "storage-failure"] as const) {
      const capture: StmtCapture[] = [];
      const step = await deleteHostRoute(
        baseEnv({
          DB: fakeDB({ capture, readingCount: 1 }),
          ADMIN_PROVISION_TOKEN: "internal-test-token",
          BACKEND_FAS:
            failure === "missing-binding" ? undefined : ({ fetch: async () => new Response(null, { status: 503 }) } as unknown as Fetcher),
        }),
        "poetry",
        config,
      );
      expect(step.status).toBe("fail");
      expect(step.detail).toContain(failure === "missing-binding" ? "requires the backend" : "HTTP 503");
      expect(capture).toHaveLength(0);
    }
  });
  it("deletes the routes row AND the apps ownership row in one batch", async () => {
    const capture: StmtCapture[] = [];
    const step = await deleteHostRoute(baseEnv({ DB: fakeDB({ capture }) }), "kanban", config);
    expect(step.status).toBe("ok");
    expect(capture).toHaveLength(1 + 4 + APP_DATA_TABLES.length + 1);
    capture.shift();
    expect(capture[2].sql).toBe("DELETE FROM app_repositories WHERE app_id = ?1");
    expect(capture[3].sql).toBe("DELETE FROM app_deploys WHERE app_id = ?1");
    expect(capture.slice(2, 4).map((c) => c.binds)).toEqual([["kanban"], ["kanban"]]);
    expect(capture[0].sql).toMatch(/^DELETE FROM routes WHERE slug = \?1 AND zone = \?2$/);
    expect(capture[0].binds).toEqual(["kanban", "freeappstore.online"]);
    expect(capture[1].sql).toMatch(/^DELETE FROM apps WHERE id = \?1$/);
    expect(capture[1].binds).toEqual(["kanban"]);
  });

  it("deletes every app data table and the app's own audit rows (#563)", async () => {
    const capture: StmtCapture[] = [];
    await deleteHostRoute(baseEnv({ DB: fakeDB({ capture }) }), "kanban", config);
    const sqls = capture.map((c) => c.sql);
    for (const table of APP_DATA_TABLES) expect(sqls).toContain(`DELETE FROM ${table} WHERE app_id = ?1`);
    expect(sqls).toContain("DELETE FROM audit_results WHERE app_id = ?1 AND store = 'apps'");
    expect(capture.every((c) => c.binds[0] === "kanban")).toBe(true);
  });

  it.skipIf(!sqlite)("covers every app_id table in the backend migrations (#563)", () => {
    const db = new sqlite!.DatabaseSync(":memory:");
    const dir = new URL("../../../packages/backend/migrations/", import.meta.url);
    for (const f of readdirSync(dir)
      .filter((n) => n.endsWith(".sql"))
      .sort())
      db.exec(readFileSync(new URL(f, dir), "utf8"));
    const tables = (
      db
        .prepare("SELECT m.name AS t FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND p.name = 'app_id'")
        .all() as { t: string }[]
    ).map((r) => r.t);
    // Deleted by name above, or kept on purpose (see APP_DATA_TABLES).
    const handled = new Set<string>([
      ...APP_DATA_TABLES,
      "app_repositories",
      "app_deploys",
      "audit_results",
      "app_owner_transfers",
      "agent_sessions",
      // Revoked by the native_revoke_on_app_delete trigger when the apps row goes (0051).
      "native_grants",
    ]);
    expect(tables.filter((t) => !handled.has(t))).toEqual([]);
  });

  it("remembers the owner only when the repo stays archived, before deleting the apps row (#575)", async () => {
    const kept: StmtCapture[] = [];
    await deleteHostRoute(baseEnv({ DB: fakeDB({ capture: kept }) }), "kanban", config, { keepRepo: true });
    expect(kept[0].sql).toMatch(/^INSERT OR REPLACE INTO unpublished_apps .* FROM apps WHERE id = \?1/);
    expect(kept[0].binds[0]).toBe("kanban");
    expect(kept[2].sql).toMatch(/^DELETE FROM apps/);
    const deleted: StmtCapture[] = [];
    await deleteHostRoute(baseEnv({ DB: fakeDB({ capture: deleted }) }), "kanban", config);
    expect(deleted[0].sql).toBe("DELETE FROM unpublished_apps WHERE id = ?1");
  });

  it("fails without a DB binding", async () => {
    const step = await deleteHostRoute(baseEnv({ DB: undefined }), "kanban", config);
    expect(step.status).toBe("fail");
  });

  it("fails when D1 throws", async () => {
    const step = await deleteHostRoute(baseEnv({ DB: fakeDB({ shouldThrow: true }) }), "kanban", config);
    expect(step.status).toBe("fail");
    expect(step.detail).toContain("D1 constraint error");
  });
});

describe("deleteRepo", () => {
  it("ok on 204", async () => {
    const { gh, deletes } = fakeGh({ apps: [] });
    const step = await deleteRepo(gh, "kanban", config);
    expect(step.status).toBe("ok");
    expect(deletes).toEqual(["/repos/freeappstore-online/kanban"]);
  });

  it("ok on 404 (already gone)", async () => {
    const { gh } = fakeGh({ apps: [], deleteStatus: 404 });
    expect((await deleteRepo(gh, "kanban", config)).status).toBe("ok");
  });

  it("names the missing token permission on 403", async () => {
    const { gh } = fakeGh({ apps: [], deleteStatus: 403 });
    const step = await deleteRepo(gh, "kanban", config);
    expect(step.status).toBe("fail");
    expect(step.detail).toContain("delete_repo");
  });
});

describe("archiveRepo", () => {
  it("ok on 200", async () => {
    const { gh, archives } = fakeGh({ apps: [] });
    const step = await archiveRepo(gh, "kanban", config);
    expect(step.status).toBe("ok");
    expect(step.detail).toContain("reversible");
    expect(archives[0]?.body).toEqual({ archived: true });
  });

  it("skips on 404: there is no repository", async () => {
    const { gh } = fakeGh({ apps: [], archiveStatus: 404 });
    expect((await archiveRepo(gh, "kanban", config)).status).toBe("skip");
  });

  it("names the missing token permission on 403", async () => {
    const { gh } = fakeGh({ apps: [], archiveStatus: 403 });
    const step = await archiveRepo(gh, "kanban", config);
    expect(step.status).toBe("fail");
    expect(step.detail).toContain("Administration: write");
  });

  it("fails on any other status", async () => {
    const { gh } = fakeGh({ apps: [], archiveStatus: 500 });
    const step = await archiveRepo(gh, "kanban", config);
    expect(step.status).toBe("fail");
    expect(step.detail).toContain("HTTP 500");
  });
});

describe("handleDeprovision", () => {
  it("runs every step and purges R2 for a full unpublish", async () => {
    const { gh, deletes } = fakeGh({ apps: [{ id: "kanban" }] });
    const r2 = fakeR2(["apps/kanban/index.html", "apps/kanban/a.js"]);
    const cfCalls: string[] = [];
    const cf: CfFn = async (path, method = "GET") => {
      cfCalls.push(`${method} ${path}`);
      return method === "GET" ? { result: [{ id: "dns1" }] } : { success: true };
    };
    const result = await handleDeprovision({ id: "kanban", store: "apps", deleteRepo: true }, baseEnv({ APPS: r2.bucket }), { gh, cf });
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => `${s.name}:${s.status}`)).toEqual([
      "registry:ok",
      "hosting_route:ok",
      "r2_objects:ok",
      "dns:ok",
      "delete_repo:ok",
    ]);
    expect(r2.deleted).toEqual(["apps/kanban/index.html", "apps/kanban/a.js"]);
    expect(cfCalls).toEqual([
      "GET /zones/zone-fas/dns_records?type=CNAME&name=kanban.freeappstore.online",
      "DELETE /zones/zone-fas/dns_records/dns1",
    ]);
    expect(deletes).toEqual(["/repos/freeappstore-online/kanban"]);
  });

  it("archives the repo (never deletes it) unless deleteRepo is set (#551)", async () => {
    const { gh, deletes, archives } = fakeGh({ apps: [] });
    const result = await handleDeprovision({ id: "kanban", store: "apps" }, baseEnv(), { gh, cf: noDns });
    expect(result.ok).toBe(true);
    expect(result.steps.find((s) => s.name === "archive_repo")?.status).toBe("ok");
    expect(result.steps.some((s) => s.name === "delete_repo")).toBe(false);
    expect(archives).toEqual([{ path: "/repos/freeappstore-online/kanban", body: { archived: true } }]);
    expect(deletes).toHaveLength(0);
  });

  it("deletes instead of archiving when deleteRepo is set", async () => {
    const { gh, archives } = fakeGh({ apps: [] });
    const result = await handleDeprovision({ id: "kanban", store: "apps", deleteRepo: true }, baseEnv(), { gh, cf: noDns });
    expect(result.steps.some((s) => s.name === "archive_repo")).toBe(false);
    expect(archives).toHaveLength(0);
  });

  it("reports not ok, after every other step ran, when archiving is forbidden", async () => {
    const { gh } = fakeGh({ apps: [{ id: "kanban" }], archiveStatus: 403 });
    const result = await handleDeprovision({ id: "kanban", store: "apps" }, baseEnv(), { gh, cf: noDns });
    expect(result.ok).toBe(false);
    expect(result.steps.find((s) => s.name === "archive_repo")?.status).toBe("fail");
    expect(result.steps.find((s) => s.name === "registry")?.status).toBe("ok");
  });

  it("still runs the other steps, and reports not ok, when repo deletion is forbidden", async () => {
    const { gh } = fakeGh({ apps: [{ id: "kanban" }], deleteStatus: 403 });
    const capture: StmtCapture[] = [];
    const result = await handleDeprovision({ id: "kanban", store: "apps", deleteRepo: true }, baseEnv({ DB: fakeDB({ capture }) }), {
      gh,
      cf: noDns,
    });
    expect(result.ok).toBe(false);
    expect(capture).toHaveLength(1 + 4 + APP_DATA_TABLES.length + 1);
    expect(result.steps.find((s) => s.name === "delete_repo")?.status).toBe("fail");
    expect(result.steps.find((s) => s.name === "registry")?.status).toBe("ok");
  });

  it("rejects an unsupported store", async () => {
    const result = await handleDeprovision({ id: "kanban", store: "games" as any }, baseEnv(), { gh: fakeGh({ apps: [] }).gh, cf: noDns });
    expect(result.ok).toBe(false);
    expect(result.steps[0].name).toBe("validation");
  });
});
