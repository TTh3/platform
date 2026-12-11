/**
 * freeappstore-host — serves every published app from R2.
 *
 * Subdomain → slug → R2 prefix lookup happens in D1; assets stream from
 * the fas-apps bucket. Security headers are emitted from this Worker
 * (single source of truth), so individual apps don't need their own
 * `_headers` file.
 */

import { isBrowserPreviewHost, serveBrowserPreview } from "./browser-preview";
import {
  contentType,
  crawlAssetResponse,
  type Env,
  etagsMatch,
  isImmutablePath,
  parseRange,
  policyFor,
  type Route,
  r2KeyFor,
  resolveRoute,
  robotsTxtFor,
  type SecurityPolicy,
  securityHeaders,
  servedPrefix,
  sitemapXmlFor,
} from "./host";
import { INSTALL_SCRIPT_PATH, injectInstallScript, installScriptResponse, wantsInstall } from "./install-handoff";
import { injectMetadata, isMonitoringFixture, type PublicApp, publicApp } from "./seo";

/**
 * Platform-infra subdomains: NOT apps. The wildcard route catches them just
 * like apps, but they're dispatched explicitly:
 *
 *  - `service` → Worker-to-Worker via service binding (zero public hop)
 *  - `redirect`→ 301/302 to a different URL
 *  - `gone`    → clean 404 for subdomains with no web target
 *
 * If you add a new platform subdomain, add a row here AND add the matching
 * [[services]] entry in wrangler.toml when type=service.
 *
 * `admin.freeappstore.online/*` is NOT in this map — that Worker has a more
 * specific route pattern (exact host + path glob), which beats `*.<zone>/*`
 * in CF's matching, so traffic skips this Worker entirely.
 */
type PlatformDispatch =
  | { type: "service"; binding: keyof Env }
  | { type: "redirect"; to: string; status?: 301 | 302 }
  | { type: "gone"; message: string };

const PLATFORM_SUBDOMAINS: Record<string, PlatformDispatch> = {
  api: { type: "service", binding: "API" },
  docs: { type: "service", binding: "KB" },
  kb: { type: "service", binding: "KB" },
  // `compliance` and `submissions` used to PROXY to compliance.pages.dev and
  // submissions.pages.dev — Pages projects this account never owned, so the
  // subdomains served strangers' sites (#459). `submissions` was a planned
  // vanity host for github.com/freeappstore-online/submissions that was never
  // wired up; `compliance` never had a target at all. Both are retired: 404,
  // never proxied, never an app route.
  compliance: {
    type: "gone",
    message: "compliance.freeappstore.online is retired. There is no compliance website; `fas check` runs locally and in CI.",
  },
  submissions: {
    type: "gone",
    message:
      "submissions.freeappstore.online is retired. Apply or submit at https://github.com/freeappstore-online/submissions/issues/new/choose.",
  },
  // `agent.freeappstore.online` is the agent Worker (workers/agent), whose own
  // route pattern beats `*.<zone>/*` — traffic never reaches this Worker. The
  // old `agent → agent.pages.dev` proxy entry here was dead code (#459).
  //
  // `publish.freeappstore.online` (freeappstore-publisher) was DECOMMISSIONED
  // 2026-06-30. Its provisioning now lives on the platform backend at
  // api.freeappstore.online/v1/publish (session-auth → admin Worker), which the
  // console's /app/publish page calls. The old subdomain is inert.
  //
  // `console` serves from R2 via a D1 routes row (apps/console) — it is NOT here,
  // it falls through to resolveRoute(). Its user-facing URL is freeappstore.online/app/.
  //
  // `create.freeappstore.online` (the VibeCode builder) was FOLDED INTO the console
  // at freeappstore.online/app/build (2026-07-18). This 301 preserves the path so
  // old builder links map 1:1: create.freeappstore.online/app/<id> →
  // freeappstore.online/app/build/app/<id>. Takes precedence over the (now inert)
  // apps/create D1 route. The old sites/create source + deploy-create.yml were
  // deleted (2026-07-20) — the builder now lives in sites/console/web/src/builder.
  create: { type: "redirect", to: "https://freeappstore.online/app/build", status: 301 },
  // www → 301 to the apex.
  www: { type: "redirect", to: "https://freeappstore.online", status: 301 },
  // `auth.freeappstore.online` is NOT a real web subdomain — the OAuth
  // callback lives at api.freeappstore.online/v1/auth/*, and `auth@...` is
  // only used as an email FROM address (Cloudflare Email Service, see
  // platform/packages/backend/src/lib/email.ts). Returning 404 (not 502)
  // because nothing is misconfigured — there is just no web target.
  auth: {
    type: "gone",
    message:
      "auth.freeappstore.online is not a web service. Auth flows live at api.freeappstore.online/v1/auth/*; the `auth@` mailbox is for email only.",
  },
};

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const host = req.headers.get("host") ?? url.host;

    if (isBrowserPreviewHost(url.hostname)) return serveBrowserPreview(req, env);

    // Slug parsing — needed for both reserved dispatch and route lookup.
    const cleaned = host.toLowerCase().split(":")[0];
    const dot = cleaned.indexOf(".");
    const slug = dot > 0 ? cleaned.slice(0, dot) : "";

    // Platform-infra subdomains short-circuit before app routing.
    // Only applies to freeappstore.online zone — custom domains skip this.
    const zone = dot > 0 ? cleaned.slice(dot + 1) : "";
    // hasOwn, not `in`: `constructor` is an app id, not Object.prototype's (#776).
    if (zone === "freeappstore.online" && Object.hasOwn(PLATFORM_SUBDOMAINS, slug)) {
      return await dispatchPlatform(req, env, slug, host);
    }

    // Cloudflare Managed robots can turn a /robots.txt redirect into a 200
    // managed-only robots file, so serve crawl files directly on www hosts.
    if (slug === "www" && zone !== "freeappstore.online") {
      const crawlResponse = generatedCrawlResponse(url, req.method, `https://${zone}`);
      if (crawlResponse) return crawlResponse;
    }

    // www.customdomain → redirect to apex
    if (slug === "www" && zone !== "freeappstore.online") {
      return Response.redirect(`https://${zone}${url.pathname}${url.search}`, 301);
    }

    // Serve from R2 if the slug is registered in D1.
    const route = await resolveRoute(env.DB, host);
    if (route) {
      const response =
        url.pathname === INSTALL_SCRIPT_PATH
          ? installScriptResponse(req.method, policyFor(route))
          : await serve(env.APPS, route, url, req, ctx);
      if (!isMonitoringFixture(route)) return response;
      // Keep canaries functional and crawlable so crawlers can observe noindex.
      const headers = new Headers(response.headers);
      headers.set("x-robots-tag", "noindex, nofollow");
      headers.set("cache-control", "no-store");
      return new Response(response.body, { status: response.status, headers });
    }

    return notFound(host);
  },
};

/**
 * Dispatch a request whose hostname matches a known platform-infra subdomain
 * (api, docs, create, etc.). The mapping decides whether to use a
 * service binding (zero public hop), a redirect, or
 * fail loudly because the subdomain is intentionally unmapped.
 */
async function dispatchPlatform(req: Request, env: Env, slug: string, host: string): Promise<Response> {
  const mapping = PLATFORM_SUBDOMAINS[slug];
  const url = new URL(req.url);

  if (mapping.type === "service") {
    const target = env[mapping.binding] as Fetcher | undefined;
    if (!target) {
      return new Response(`Reserved subdomain ${host} has no service binding configured.\n`, {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return await target.fetch(req);
  }
  if (mapping.type === "redirect") {
    return Response.redirect(`${mapping.to}${url.pathname}${url.search}`, mapping.status ?? 301);
  }
  // type === "gone" — there's intentionally no web target. Clean 404 with
  // explanation, not a 502 (nothing is misconfigured).
  return new Response(`${mapping.message}\n`, {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

async function serve(bucket: R2Bucket, route: Route, url: URL, req: Request, _ctx: ExecutionContext): Promise<Response> {
  const method = req.method;
  const ifNoneMatch = req.headers.get("if-none-match");
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }

  const isRoot = url.pathname === "/" || url.pathname === "/index.html";
  const isCrawl = url.pathname === "/robots.txt" || url.pathname === "/sitemap.xml";
  if (isCrawl && isMonitoringFixture(route)) {
    if (url.pathname === "/sitemap.xml") return notFound(url.hostname, url.pathname);
    return new Response(method === "HEAD" ? null : "User-agent: *\nAllow: /\n", {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const policy = policyFor(route);
  const app = isRoot || isCrawl ? await publicApp(route) : undefined;
  if (isCrawl) return appCrawlResponse(bucket, route, url, method, app, ifNoneMatch, policy);

  const key = r2KeyFor(route, url.pathname);
  const range = requestedRange(key, req);
  let obj = await getRange(bucket, key, range);
  if (typeof obj === "number") {
    const headers = securityHeaders({ htmlCache: !isImmutablePath(url.pathname), ...policy });
    headers.set("content-range", `bytes */${obj}`);
    return new Response(null, { status: 416, headers });
  }
  let servedKey = key;

  // SPA fallback: if the requested path has no file extension and missed,
  // serve the app's index.html so client-side routers can take over. Static
  // assets (with extensions) still 404 — we don't want to mask missing JS
  // bundles or images.
  if (!obj && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    const fallbackKey = `${servedPrefix(route)}/index.html`;
    obj = await bucket.get(fallbackKey);
    if (obj) servedKey = fallbackKey;
  }

  if (!obj) return notFound(url.hostname, url.pathname);

  // Resolve MIME from the KEY (the file we actually served), not the URL
  // pathname. They differ when the URL is `/` or ends with `/` — r2KeyFor
  // defaults to `index.html`, but `url.pathname` is still `/`, which has
  // no extension and would resolve to `application/octet-stream`. With
  // X-Content-Type-Options: nosniff that downloads instead of rendering.
  const ct = servedKey === key ? contentType(key) : "text/html; charset=utf-8";
  // htmlCache is the short, revalidating policy; only hashed assets are immutable.
  const shortCache = ct.startsWith("text/html") || !isImmutablePath(url.pathname);
  // Only the root resolves `app` (crawl files returned above).
  const rewrite = ct.startsWith("text/html") ? htmlRewrite(url, app) : undefined;

  // 304 Not Modified: skip the body transfer when the browser already has
  // a fresh copy. Saves bandwidth on every refresh of every asset. The
  // R2 object metadata fetch still happens, but the body stream isn't read.
  if (!rewrite && etagsMatch(ifNoneMatch, obj.httpEtag)) {
    const headers = securityHeaders({ htmlCache: shortCache, ...policy });
    headers.set("etag", obj.httpEtag);
    return new Response(null, { status: 304, headers });
  }

  const response = respond(obj, ct, method, shortCache, policy);
  return rewrite ? rewrite(response) : ranged(response, obj, range);
}

/**
 * Byte ranges (#739): Safari only plays <audio>/<video> from a server that
 * answers them, and seeking needs them everywhere. Never for HTML, which may
 * be rewritten.
 */
function requestedRange(key: string, req: Request): R2Range | null {
  return contentType(key).startsWith("text/html") ? null : parseRange(req.headers.get("range"));
}

/** Advertise byte ranges, and turn a range read into its 206. */
function ranged(response: Response, obj: R2ObjectBody, range: R2Range | null): Response {
  response.headers.set("accept-ranges", "bytes");
  // R2 reports a range on every read; only a ranged request gets a 206.
  if (!range || !obj.range) return response;
  const { offset, length } = resolvedRange(obj.range, obj.size);
  response.headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
  return new Response(response.body, { status: 206, headers: response.headers });
}

/** The object (or the requested range of it), or its size when the range starts past the end. */
async function getRange(bucket: R2Bucket, key: string, range: R2Range | null): Promise<R2ObjectBody | null | number> {
  if (!range) return bucket.get(key);
  try {
    return await bucket.get(key, { range });
  } catch (e) {
    // R2 rejects a range that starts past the end of the object.
    const head = await bucket.head(key);
    if (!head) throw e;
    return head.size;
  }
}

/** The absolute offset and length R2 served for a range request. */
function resolvedRange(range: R2Range, size: number): { offset: number; length: number } {
  if ("suffix" in range && range.suffix !== undefined) {
    const length = Math.min(range.suffix, size);
    return { offset: size - length, length };
  }
  const offset = "offset" in range ? (range.offset ?? 0) : 0;
  const length = "length" in range && range.length !== undefined ? Math.min(range.length, size - offset) : size - offset;
  return { offset, length };
}

/**
 * HTML the Worker rewrites, which therefore differs from the R2 object and
 * never answers 304: the public root's metadata, and the install bar for
 * companion visits (`?install=1`, #621). Undefined leaves the bytes as stored.
 */
function htmlRewrite(url: URL, app: PublicApp | undefined): ((response: Response) => Response) | undefined {
  const install = wantsInstall(url);
  if (!app && !install) return undefined;
  return (response) => {
    const described = app ? injectMetadata(response, app) : response;
    return install ? injectInstallScript(described) : described;
  };
}

async function appCrawlResponse(
  bucket: R2Bucket,
  route: Route,
  url: URL,
  method: string,
  app: Awaited<ReturnType<typeof publicApp>>,
  ifNoneMatch: string | null,
  policy: SecurityPolicy,
): Promise<Response> {
  const root = (app || route.zone !== "freeappstore.online") && (await bucket.get(`${servedPrefix(route)}/index.html`));
  let noindex = false;
  let canonical = new URL(app?.appUrl || url.origin).href;
  if (root) {
    await new HTMLRewriter()
      .on("meta", {
        element(el: Element) {
          // Crawler names/directives are case-insensitive. Only standalone
          // tokens opt out: max-image-preview:none still permits indexing.
          const name = el.getAttribute("name")?.trim().toLowerCase();
          if (name !== "robots" && name !== "googlebot") return;
          const directives = (el.getAttribute("content") ?? "").toLowerCase().split(/[,\s]+/);
          if (directives.includes("noindex") || directives.includes("none")) noindex = true;
        },
      })
      .on('link[rel="canonical"]', {
        element(el: Element) {
          const href = el.getAttribute("href");
          if (href?.trim()) {
            try {
              canonical = new URL(href, url.origin).href;
            } catch {}
          }
        },
      })
      .transform(new Response(root.body))
      .text();
  }
  const ready = root && !noindex && canonical === `${url.origin}/`;
  if (!ready) {
    if (url.pathname === "/sitemap.xml") return notFound(url.hostname, url.pathname);
    return new Response(method === "HEAD" ? null : root ? "User-agent: *\nAllow: /\n" : "User-agent: *\nDisallow: /\n", {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  // Preserve an app's multipage sitemap and robots exclusions only after
  // the public/root/canonical checks shared with generated crawl files.
  const authored = await bucket.get(r2KeyFor(route, url.pathname));
  if (authored) return crawlAssetResponse(authored, url.pathname, method, ifNoneMatch, policy);
  return generatedCrawlResponse(url, method, url.origin, policy)!;
}

function generatedCrawlResponse(url: URL, method: string, origin = url.origin, policy: SecurityPolicy = {}): Response | null {
  if (url.pathname !== "/robots.txt" && url.pathname !== "/sitemap.xml") return null;

  const isRobots = url.pathname === "/robots.txt";
  const body = isRobots ? robotsTxtFor(origin) : sitemapXmlFor(origin);
  const headers = securityHeaders({ htmlCache: true, ...policy });
  headers.set("content-type", isRobots ? "text/plain; charset=utf-8" : "application/xml; charset=utf-8");
  headers.set("cache-control", "public, max-age=3600, must-revalidate");
  return new Response(method === "HEAD" ? null : body, { headers });
}

function respond(obj: R2ObjectBody, ct: string, method: string, shortCache: boolean, policy: SecurityPolicy = {}): Response {
  // Headers are constructed in securityHeaders() so the policy lives in one
  // testable place. We just layer content-type + etag on top.
  const headers = securityHeaders({ htmlCache: shortCache, ...policy });
  headers.set("content-type", ct);
  headers.set("etag", obj.httpEtag);
  // HEAD requests get headers only.
  return new Response(method === "HEAD" ? null : obj.body, { headers });
}

function notFound(host: string, path?: string): Response {
  const body = path ? `Not Found: ${host} has no asset at ${path}.\n` : `Not Found: no app registered at ${host}.\n`;
  return new Response(body, {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}
