import {
  cfApi,
  decodeRegistry,
  encodeRegistry,
  type GhFn,
  ghApi,
  type PublishEnv,
  STORE_CONFIG,
  type Step,
  type Store,
  type StoreConfig,
} from "./publish";

/** Injectable Cloudflare API caller, mirroring GhFn. */
export type CfFn = (path: string, method?: string, body?: unknown) => Promise<any>;

export interface DeprovisionRequest {
  id: string;
  store: Store;
  deleteRepo?: boolean;
}

export interface DeprovisionEnv extends PublishEnv {
  /** Path B host bucket (fas-apps) — purge apps/<id>/* here. */
  APPS?: R2Bucket;
}

const REGISTRY_READ_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

type RegistryReadOptions = {
  /** Injectable only to keep retry regression tests fast. */
  wait?: (ms: number) => Promise<void>;
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientRegistryReadFailure(registryFile: any): boolean {
  const status = registryFile?.__status;
  return status === 404 || status === 429 || (typeof status === "number" && status >= 500 && status < 600);
}

function registryReadFailureDetail(registryFile: any): string {
  const status = typeof registryFile?.__status === "number" ? registryFile.__status : "unknown";
  const message =
    typeof registryFile?.message === "string"
      ? registryFile.message
      : typeof registryFile?.__raw === "string"
        ? registryFile.__raw
        : "GitHub returned no file content";
  return `Could not read registry.json (HTTP ${status}: ${message})`;
}

/** Remove the app's entry from the storefront's registry.json, retry-once on
 *  409 like writeRegistryWithRetry. Registry reads retry transient GitHub
 *  responses because cleanup can follow a successful registry write before
 *  GitHub's contents endpoint has caught up. Done in-process: the previous
 *  implementation fetched the worker's own public /api/unpublish URL, which
 *  goes through CF Access and was answered with a 302 to the login page — so
 *  every deprovision reported "Not in registry" while the entry stayed put. */
export async function removeRegistryEntry(gh: GhFn, id: string, config: StoreConfig, options: RegistryReadOptions = {}): Promise<Step> {
  const registryPath = `/repos/${config.org}/${config.storeRepo}/contents/${config.registryPath}`;
  const key = config.registryKey;
  const waitForRetry = options.wait ?? wait;

  const attempt = async (): Promise<Step | null> => {
    let registryFile: any;
    for (let readAttempt = 0; readAttempt <= REGISTRY_READ_RETRY_DELAYS_MS.length; readAttempt++) {
      registryFile = await gh(registryPath);
      if (registryFile?.content) break;
      if (!isTransientRegistryReadFailure(registryFile) || readAttempt === REGISTRY_READ_RETRY_DELAYS_MS.length) {
        return { name: "registry", status: "fail", detail: registryReadFailureDetail(registryFile) };
      }
      await waitForRetry(REGISTRY_READ_RETRY_DELAYS_MS[readAttempt]);
    }
    const content = decodeRegistry(registryFile);
    const items: any[] = content[key] || [];
    const remaining = items.filter((a) => a?.id !== id);
    if (remaining.length === items.length) {
      return { name: "registry", status: "skip", detail: "Not in registry" };
    }
    content[key] = remaining;
    const updateResult = await gh(registryPath, "PUT", {
      message: `Unpublish ${id}`,
      content: encodeRegistry(content),
      sha: registryFile.sha,
    });
    if (updateResult.content) return { name: "registry", status: "ok", detail: "Removed" };
    if (updateResult.__status === 409) return null;
    return { name: "registry", status: "fail", detail: updateResult.message || "Failed to update registry.json" };
  };

  const first = await attempt();
  if (first !== null) return first;
  const second = await attempt();
  if (second !== null) return second;
  return { name: "registry", status: "fail", detail: "Registry write contended twice — retry the unpublish" };
}

/**
 * Every D1 table keyed by app_id that holds the app's state, credentials or
 * privileges. Unpublish deletes all of it: whoever publishes the id next must
 * not inherit the old app's secrets, proxy rules, webhooks, roles or its users'
 * data (#563). deprovision.test.ts checks this list against the migrations.
 * audit_results is deleted separately (it also holds FGS games' rows).
 * Kept on purpose: app_owner_transfers (audit trail) and agent_sessions (each
 * user's own VibeCode history).
 */
export const APP_DATA_TABLES = [
  "app_secrets",
  "app_proxy_allowlist",
  "app_proxy_usage",
  "app_webhooks",
  "app_roles",
  "kv",
  "counters",
  "documents",
  "photos", // R2 objects become unreachable; the upload lifecycle removes them.
  "collection_settings",
  "data_room_documents",
  "data_room_members",
  "data_rooms",
  "app_rooms",
  "push_schedules",
  "push_subscriptions",
  "app_votes",
  "app_analytics",
  "app_logs",
  "proxy_receipt_gaps", // 0073 (#961): transport recording-gap counters belong to this app.
  "auth_codes",
  "user_key_grants", // 0074 (#504): explicit user-key permissions for this app
  "app_oauth_grants", // 0071 (#942): connected-provider tokens per user and app
  "oauth_connect_states", // 0071
  "app_deploy_limits",
  // Community generation (0053). Children first; artifact R2 objects become unreachable.
  "generation_events", // 0058 (#827)
  "generation_activity", // 0065: includes account-linked generation diagnostics.
  "speech_requests", // 0064: remove this app's catalog associations.
  "generation_leases",
  "generation_submissions",
  "generation_artifacts",
  "generation_jobs",
  "generation_sets",
  "generation_blocks",
  "generation_audit",
  "generation_settings", // 0061 (#842)
  "content_reports", // 0063 (#894)
  "human_readings", // Publisher-curated readings; children before their catalog.
  "human_reading_attempts",
  "human_reading_items",
] as const;

/** Delete the D1 rows of an app: the `routes` row the host reads, the `apps`
 *  ownership row, the keyless-deploy pin and sessions, and every app data
 *  table. One batch so they can't drift. */
export async function deleteHostRoute(
  env: DeprovisionEnv,
  id: string,
  config: StoreConfig,
  opts: { keepRepo?: boolean } = {},
): Promise<Step> {
  if (!env.DB) {
    return { name: "hosting_route", status: "fail", detail: "D1 binding not available" };
  }
  try {
    // The backend owns the private audio bucket. Clean it before dropping its
    // object index, including when an admin bypasses the public /unpublish API.
    const readings = await env.DB.prepare("SELECT COUNT(*) AS n FROM human_readings WHERE app_id = ?1").bind(id).first<{ n: number }>();
    if (readings && readings.n > 0) {
      if (!env.BACKEND_FAS || !env.ADMIN_PROVISION_TOKEN) {
        return { name: "hosting_route", status: "fail", detail: "Human reading cleanup requires the backend binding and internal token" };
      }
      const cleanup = await env.BACKEND_FAS.fetch(`https://backend/v1/internal/apps/${encodeURIComponent(id)}/human-readings/cleanup`, {
        method: "POST",
        headers: { "X-Internal-Token": env.ADMIN_PROVISION_TOKEN },
      });
      if (!cleanup.ok) {
        return {
          name: "hosting_route",
          status: "fail",
          detail: `Human reading cleanup failed (HTTP ${cleanup.status}); app rows retained for retry`,
        };
      }
    }
    const routesStmt = env.DB.prepare("DELETE FROM routes WHERE slug = ?1 AND zone = ?2").bind(id, config.domain);
    const appsStmt = env.DB.prepare("DELETE FROM apps WHERE id = ?1").bind(id);
    // The keyless-deploy repository pin and sessions (#460): a re-created app id
    // must be able to pin its new repository, and the old repo must lose access.
    const pinStmt = env.DB.prepare("DELETE FROM app_repositories WHERE app_id = ?1").bind(id);
    const deploysStmt = env.DB.prepare("DELETE FROM app_deploys WHERE app_id = ?1").bind(id);
    const dataStmts = APP_DATA_TABLES.map((table) => env.DB!.prepare(`DELETE FROM ${table} WHERE app_id = ?1`).bind(id));
    const auditStmt = env.DB.prepare("DELETE FROM audit_results WHERE app_id = ?1 AND store = 'apps'").bind(id);
    // An archived repo keeps blocking the id, so remember whose it was: that
    // owner can publish it again (#575). A deleted repo frees the id for anyone.
    const ownerStmt = opts.keepRepo
      ? env.DB.prepare(
          "INSERT OR REPLACE INTO unpublished_apps (id, owner_id, owner_login, unpublished_at) SELECT id, owner_id, owner_login, ?2 FROM apps WHERE id = ?1 AND owner_login IS NOT NULL",
        ).bind(id, Date.now())
      : env.DB.prepare("DELETE FROM unpublished_apps WHERE id = ?1").bind(id);
    // ownerStmt first: it reads the apps row the next statements delete.
    await env.DB.batch([ownerStmt, routesStmt, appsStmt, pinStmt, deploysStmt, ...dataStmts, auditStmt]);
    return { name: "hosting_route", status: "ok", detail: "Route, ownership row and app data deleted" };
  } catch (e: any) {
    return { name: "hosting_route", status: "fail", detail: e?.message ?? "D1 delete failed" };
  }
}

export async function purgeR2Objects(env: DeprovisionEnv, id: string, config: StoreConfig): Promise<Step> {
  const prefix = `${config.registryKey}/${id}/`;
  if (!env.APPS) {
    return { name: "r2_objects", status: "skip", detail: "R2 binding (APPS) not available" };
  }
  try {
    let deleted = 0;
    let cursor: string | undefined;
    do {
      const listed = await env.APPS.list({ prefix, cursor });
      if (listed.objects.length > 0) {
        await env.APPS.delete(listed.objects.map((o) => o.key));
        deleted += listed.objects.length;
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
    return { name: "r2_objects", status: "ok", detail: `${deleted} object(s) under ${prefix}` };
  } catch (e: any) {
    return { name: "r2_objects", status: "fail", detail: e?.message ?? "R2 purge failed" };
  }
}

function cfError(res: any): string {
  return res?.errors?.[0]?.message ?? `HTTP ${res?.__status ?? "?"}`;
}

export async function deleteDnsRecords(cf: CfFn, env: DeprovisionEnv, id: string, config: StoreConfig): Promise<Step> {
  const zone = config.zoneIdFromEnv(env);
  if (!zone) return { name: "dns", status: "fail", detail: "zone id not configured" };
  try {
    const list = await cf(`/zones/${zone}/dns_records?type=CNAME&name=${id}.${config.domain}`);
    // A failed list used to read as "0 records deleted" (#283).
    if (list?.success === false) return { name: "dns", status: "fail", detail: `listing DNS records failed: ${cfError(list)}` };
    const records: { id: string }[] = list.result ?? [];
    const failed: string[] = [];
    for (const rec of records) {
      const del = await cf(`/zones/${zone}/dns_records/${rec.id}`, "DELETE");
      // 404: already gone. Anything else unsuccessful used to count as deleted.
      if (del?.success !== true && del?.__status !== 404) failed.push(`${rec.id} (${cfError(del)})`);
    }
    if (failed.length) {
      return {
        name: "dns",
        status: "fail",
        detail: `${records.length - failed.length}/${records.length} record(s) deleted; failed: ${failed.join(", ")}`,
      };
    }
    return { name: "dns", status: "ok", detail: `${records.length} record(s) deleted` };
  } catch (e: any) {
    return { name: "dns", status: "fail", detail: e?.message ?? "DNS delete failed" };
  }
}

/** DELETE the org repo. 404 counts as done. 403 is the token lacking the
 *  delete-repository permission — say so, because "HTTP 403" alone sent the
 *  first investigation of this step to CF Access instead of the token. */
export async function deleteRepo(gh: GhFn, id: string, config: StoreConfig): Promise<Step> {
  try {
    const res = await gh(`/repos/${config.org}/${id}`, "DELETE");
    const status: number | undefined = res.__status;
    if (status === 204 || status === 404) return { name: "delete_repo", status: "ok", detail: status === 404 ? "Already gone" : "Deleted" };
    if (status === 403) {
      return {
        name: "delete_repo",
        status: "fail",
        detail: "HTTP 403 — GITHUB_TOKEN lacks repo deletion (classic scope delete_repo / fine-grained Administration: write)",
      };
    }
    return { name: "delete_repo", status: "fail", detail: `HTTP ${status ?? "?"}${res.message ? ` ${res.message}` : ""}` };
  } catch (e: any) {
    return { name: "delete_repo", status: "fail", detail: e?.message ?? "GitHub delete failed" };
  }
}

/** Archive the org repo (reversible, unlike delete) so an unpublished app does not
 *  keep a live-looking, writable repo whose deploy workflow now fails on every
 *  push (#551). 404 means there is no repo; 403 is the token lacking admin rights. */
export async function archiveRepo(gh: GhFn, id: string, config: StoreConfig): Promise<Step> {
  try {
    const res = await gh(`/repos/${config.org}/${id}`, "PATCH", { archived: true });
    const status: number | undefined = res.__status;
    if (status === 200)
      return {
        name: "archive_repo",
        status: "ok",
        detail: `Archived ${config.org}/${id} (reversible: unarchive it, or publish ${id} again)`,
      };
    if (status === 404) return { name: "archive_repo", status: "skip", detail: "No repository to archive" };
    if (status === 403) {
      return {
        name: "archive_repo",
        status: "fail",
        detail: "HTTP 403 — GITHUB_TOKEN cannot archive repositories (fine-grained Administration: write)",
      };
    }
    return { name: "archive_repo", status: "fail", detail: `HTTP ${status ?? "?"}${res.message ? ` ${res.message}` : ""}` };
  } catch (e: any) {
    return { name: "archive_repo", status: "fail", detail: e?.message ?? "GitHub archive failed" };
  }
}

export async function handleDeprovision(
  req: DeprovisionRequest,
  env: DeprovisionEnv,
  deps?: { gh?: GhFn; cf?: CfFn },
): Promise<{ ok: boolean; id: string; steps: Step[] }> {
  const config = STORE_CONFIG[req.store];
  if (!req.id || !config) {
    return { ok: false, id: req.id, steps: [{ name: "validation", status: "fail", detail: "id and a supported store are required" }] };
  }
  const gh: GhFn = deps?.gh ?? ((path, method, body) => ghApi(env, path, method, body));
  const cf: CfFn = deps?.cf ?? ((path, method, body) => cfApi(env, path, method, body));

  const steps: Step[] = [];
  steps.push(await removeRegistryEntry(gh, req.id, config));
  steps.push(await deleteHostRoute(env, req.id, config, { keepRepo: !req.deleteRepo }));
  steps.push(await purgeR2Objects(env, req.id, config));
  steps.push(await deleteDnsRecords(cf, env, req.id, config));
  steps.push(await (req.deleteRepo ? deleteRepo(gh, req.id, config) : archiveRepo(gh, req.id, config)));

  const ok = steps.every((s) => s.status !== "fail");
  return { ok, id: req.id, steps };
}
