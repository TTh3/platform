// The real host Worker in workerd (#7): a D1 `routes` row maps a hostname to an
// R2 prefix, and reserved subdomains dispatch to service bindings. Real D1 and
// R2; the API/KB Workers and the internet are local stand-ins (vitest.runtime.ts).

import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

const INDEX_HTML = "<!doctype html><title>Dict</title>";
const APP_JS = "console.log('dict')";
const AUDIO = "0123456789abcdefghij";

const get = (url: string, init?: RequestInit) => exports.default.fetch(new Request(url, init));

beforeAll(async () => {
  const now = Date.now();
  const route = env.DB.prepare(
    "INSERT OR REPLACE INTO routes (slug, zone, r2_prefix, store, hosted_on, created_at, updated_at) VALUES (?, ?, ?, 'apps', 'r2', ?, ?)",
  );
  const isolated = env.DB.prepare(
    "INSERT OR REPLACE INTO routes (slug, zone, r2_prefix, store, hosted_on, created_at, updated_at, cross_origin_isolated) VALUES (?, ?, ?, 'apps', 'r2', ?, ?, 1)",
  );
  await env.DB.batch([
    route.bind("dict", "freeappstore.online", "apps/dict", now, now),
    route.bind("seo", "freeappstore.online", "apps/seo", now, now),
    route.bind("unbuilt", "freeappstore.online", "apps/unbuilt", now, now),
    route.bind("smoke-sandbox", "freeappstore.online", "apps/smoke-sandbox", now, now),
    route.bind("agentcoder", "space", "apps/agentcoder", now, now),
    route.bind("constructor", "freeappstore.online", "apps/constructor", now, now),
    route.bind("console", "freeappstore.online", "apps/console", now, now),
    isolated.bind("wasm", "freeappstore.online", "apps/wasm", now, now),
  ]);
  await env.APPS.put("apps/dict/index.html", INDEX_HTML);
  await env.APPS.put("apps/smoke-sandbox/index.html", '<html><head><title>Monitoring sandbox</title></head><body>Canary ready</body></html>');
  await env.APPS.put("apps/smoke-sandbox/sitemap.xml", '<urlset>Old fixture sitemap</urlset>');
  await env.APPS.put("apps/seo/index.html", '<!doctype html><html><head><title>My custom title</title><meta name="robots" content="index,follow"><meta property="og:image" content="/my.png"></head><body><div id="root"></div><script>const x="<title>preserved</title>";</script></body></html>');
  await env.APPS.put("apps/dict/assets/app.js", APP_JS);
  await env.APPS.put("apps/dict/manifest.json", "{}");
  await env.APPS.put("apps/dict/audio/word.mp3", AUDIO);
  await env.APPS.put("apps/agentcoder/index.html", "<!doctype html><title>AgentCoder</title>");
  await env.APPS.put("apps/constructor/index.html", "<!doctype html><title>Constructor</title>");
  await env.APPS.put("apps/console/index.html", "<!doctype html><title>Console</title>");
  await env.APPS.put("apps/console/assets/index.js", "console.log('console')");
  await env.APPS.put("apps/console/preview/index.html", "<!doctype html><title>Browser preview</title>");
  await env.APPS.put("apps/console/preview/runtime.js", "// preview runtime");
  await env.APPS.put("apps/wasm/index.html", "<!doctype html><title>Wasm</title>");
  await env.APPS.put("apps/wasm/assets/app.js", "console.log('wasm')");
});

describe("media: types and byte ranges (#739)", () => {
  const url = "https://dict.freeappstore.online/audio/word.mp3";

  it("serves audio typed, and says ranges are supported", async () => {
    const res = await get(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(await res.text()).toBe(AUDIO);
  });

  it.each([
    ["bytes=0-1", "01", "bytes 0-1/20"],
    ["bytes=10-", "abcdefghij", "bytes 10-19/20"],
    ["bytes=-3", "hij", "bytes 17-19/20"],
    ["bytes=15-99", "fghij", "bytes 15-19/20"],
  ])("answers Range %s with 206 and the slice", async (range, body, contentRange) => {
    const res = await get(url, { headers: { range } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(contentRange);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("content-security-policy")).toBeTruthy();
    expect(await res.text()).toBe(body);
  });

  it("answers 416 for a range past the end", async () => {
    const res = await get(url, { headers: { range: "bytes=50-60" } });
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe("bytes */20");
  });

  it("serves the whole object for a multi-range request", async () => {
    const res = await get(url, { headers: { range: "bytes=0-1,4-5" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(AUDIO);
  });

  it("ignores Range on HTML", async () => {
    const res = await get("https://dict.freeappstore.online/", { headers: { range: "bytes=0-3" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX_HTML);
  });
});

describe("serving an app: D1 routes row → R2 object", () => {
  it("serves isolated browser previews through the real wildcard host without an app route", async () => {
    const origin = `https://preview-${"a".repeat(32)}.freeappstore.online`;
    const response = await get(`${origin}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Browser preview");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors https://freeappstore.online https://console.freeappstore.online");
    expect((await get(`${origin}/preview/runtime.js`)).headers.get("content-type")).toContain("javascript");
    expect((await get(`${origin}/index.html`)).status).toBe(404);
    expect((await get(`${origin}/sw.js`)).status).toBe(404);
  });

  it("keeps designated monitoring fixtures accessible but out of discovery, including cached responses", async () => {
    for (const path of ["/", "/health", "/index.html"]) {
      const first = await get(`https://smoke-sandbox.freeappstore.online${path}`);
      expect(first.status).toBe(200);
      expect(first.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(first.headers.get("cache-control")).toBe("no-store");
      expect(first.headers.get("content-security-policy")).toBeTruthy();
      expect(await first.text()).toContain("Canary ready");
      const etag = first.headers.get("etag")!;
      const cached = await get(`https://smoke-sandbox.freeappstore.online${path}`, { headers: { "if-none-match": etag } });
      expect(cached.status).toBe(304);
      expect(cached.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const head = await get(`https://smoke-sandbox.freeappstore.online${path}`, { method: "HEAD" });
      expect(head.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(await head.text()).toBe("");
    }
    const robots = await get("https://smoke-sandbox.freeappstore.online/robots.txt");
    expect(await robots.text()).toBe("User-agent: *\nAllow: /\n");
    expect((await get("https://smoke-sandbox.freeappstore.online/sitemap.xml")).status).toBe(404);
  });
  it("serves / from the app's R2 prefix with the platform's security headers", async () => {
    const res = await get("https://dict.freeappstore.online/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX_HTML);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(res.headers.get("content-security-policy")).toBeTruthy();
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
    expect(res.headers.get("etag")).toBeTruthy();
    const pp = res.headers.get("permissions-policy") ?? "";
    for (const f of ["microphone", "camera", "geolocation", "midi", "gyroscope", "accelerometer", "usb"]) {
      expect(pp).toContain(`${f}=(self)`);
    }
    // Media embeds (YouTube/Vimeo/Spotify) get fullscreen/autoplay/DRM (#288).
    for (const f of ["fullscreen", "autoplay", "encrypted-media", "picture-in-picture", "gamepad", "clipboard-write"]) {
      expect(pp).toContain(`${f}=*`);
    }
    // FreeAppStore apps take no payments (#289).
    expect(pp).toContain("payment=()");
    // Isolation is opt-in (#286). A default app must not send COOP/COEP.
    expect(res.headers.get("cross-origin-opener-policy")).toBeNull();
    expect(res.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect(pp).not.toContain("cross-origin-isolated");
  });

  it("sends COOP/COEP on every response for an opted-in app, and not for a neighbour", async () => {
    const html = await get("https://wasm.freeappstore.online/");
    expect(html.status).toBe(200);
    expect(html.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(html.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
    expect(html.headers.get("permissions-policy")).toContain("cross-origin-isolated=(self)");
    await html.body?.cancel();

    const asset = await get("https://wasm.freeappstore.online/assets/app.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(asset.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
    await asset.body?.cancel();

    const neighbour = await get("https://dict.freeappstore.online/assets/app.js");
    expect(neighbour.headers.get("cross-origin-opener-policy")).toBeNull();
    expect(neighbour.headers.get("cross-origin-embedder-policy")).toBeNull();
    await neighbour.body?.cancel();
  });

  it("serves the creator console with the strict first-party policy on every response (#497)", async () => {
    for (const path of ["/", "/publish", "/assets/index.js"]) {
      const res = await get(`https://console.freeappstore.online${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).toContain("form-action 'self'");
      expect(csp, path).not.toContain("'unsafe-eval'");
      await res.body?.cancel();
    }
    const app = await get("https://dict.freeappstore.online/");
    expect(app.headers.get("x-frame-options")).toBeNull();
    await app.body?.cancel();
  });

  it("serves assets with their own type and a long immutable cache", async () => {
    const res = await get("https://dict.freeappstore.online/assets/app.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(APP_JS);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("keeps unhashed public files (manifest, icons, sw.js) on a short, revalidating cache", async () => {
    const res = await get("https://dict.freeappstore.online/manifest.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
    await res.body?.cancel();
  });

  it("falls back to index.html for client-side routes, but not for missing assets", async () => {
    const route = await get("https://dict.freeappstore.online/word/hello");
    expect(route.status).toBe(200);
    expect(await route.text()).toBe(INDEX_HTML);

    const asset = await get("https://dict.freeappstore.online/assets/missing.js");
    expect(asset.status).toBe(404);
    expect(await asset.text()).toBe(
      "Not Found: dict.freeappstore.online has no asset at /assets/missing.js.\n",
    );
  });

  it("answers 304 to a matching If-None-Match, and HEAD without a body", async () => {
    const first = await get("https://dict.freeappstore.online/assets/app.js");
    const etag = first.headers.get("etag")!;
    await first.body?.cancel();

    const cached = await get("https://dict.freeappstore.online/assets/app.js", { headers: { "if-none-match": etag } });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");

    const head = await get("https://dict.freeappstore.online/assets/app.js", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("etag")).toBe(etag);
    expect(await head.text()).toBe("");
  });

  it("refuses writes to an app", async () => {
    const res = await get("https://dict.freeappstore.online/", { method: "POST", body: "x" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("404s a hostname with no routes row", async () => {
    const res = await get("https://nobody.freeappstore.online/");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("no app registered at nobody.freeappstore.online");
  });

  it("generates robots.txt and sitemap.xml for an app", async () => {
    const robots = await get("https://seo.freeappstore.online/robots.txt");
    expect(robots.status).toBe(200);
    expect(robots.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await robots.text()).toContain("https://seo.freeappstore.online/sitemap.xml");

    const sitemap = await get("https://seo.freeappstore.online/sitemap.xml");
    expect(sitemap.headers.get("content-type")).toMatch(/^application\/xml/);
  });

  it("serves authored crawl files with all lesson URLs, exclusions and normal HEAD/ETag behavior", async () => {
    const xml = '<urlset><url><loc>https://seo.freeappstore.online/lesson/one</loc></url><url><loc>https://seo.freeappstore.online/lesson/two</loc></url></urlset>';
    const robots = 'User-agent: *\nDisallow: /workspace/\nSitemap: https://seo.freeappstore.online/sitemap.xml\n';
    await env.APPS.put("apps/seo/sitemap.xml", xml);
    await env.APPS.put("apps/seo/robots.txt", robots);
    for (const [file, body, type] of [["sitemap.xml", xml, "application/xml"], ["robots.txt", robots, "text/plain"]]) {
      const url = `https://seo.freeappstore.online/${file}`;
      const response = await get(url);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(body);
      expect(response.headers.get("content-type")).toBe(`${type}; charset=utf-8`);
      expect(response.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
      const etag = response.headers.get("etag")!;
      const head = await get(url, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      expect(head.headers.get("etag")).toBe(etag);
      const cached = await get(url, { headers: { "if-none-match": etag } });
      expect(cached.status).toBe(304);
      expect(await cached.text()).toBe("");
    }
  });

  it("generates only the missing crawl file when the other file is authored", async () => {
    await env.APPS.put("apps/seo/sitemap.xml", "<urlset><url><loc>https://seo.freeappstore.online/lesson</loc></url></urlset>");
    const robots = await get("https://seo.freeappstore.online/robots.txt");
    expect(await robots.text()).toContain("Sitemap: https://seo.freeappstore.online/sitemap.xml");
    expect(await (await get("https://seo.freeappstore.online/sitemap.xml")).text()).toContain("/lesson</loc>");
  });
});

describe("custom domains", () => {
  it("serves a custom domain from its own routes row", async () => {
    const res = await get("https://agentcoder.space/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("AgentCoder");
  });

  it("preserves crawl discovery for an existing custom-domain site", async () => {
    const robots = await get("https://agentcoder.space/robots.txt");
    expect(await robots.text()).toContain("Sitemap: https://agentcoder.space/sitemap.xml");
    const sitemap = await get("https://agentcoder.space/sitemap.xml");
    expect(sitemap.status).toBe(200);
    expect(await sitemap.text()).toContain("https://agentcoder.space/");
  });

  it("redirects www to the apex, but serves www crawl files directly", async () => {
    const www = await get("https://www.agentcoder.space/docs?x=1", { redirect: "manual" });
    expect(www.status).toBe(301);
    expect(www.headers.get("location")).toBe("https://agentcoder.space/docs?x=1");

    const robots = await get("https://www.agentcoder.space/robots.txt");
    expect(robots.status).toBe(200);
    expect(await robots.text()).toContain("https://agentcoder.space/sitemap.xml");
  });
});

describe("reserved platform subdomains", () => {
  it("serves an app whose id is an Object.prototype key (#776)", async () => {
    const res = await get("https://constructor.freeappstore.online/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<!doctype html><title>Constructor</title>");
  });

  it("dispatches api.* to the API service binding, unchanged", async () => {
    const res = await get("https://api.freeappstore.online/v1/health?x=1", { method: "POST", body: "{}" });
    expect(await res.json()).toMatchObject({ binding: "API", url: "https://api.freeappstore.online/v1/health?x=1", method: "POST" });
  });

  it("dispatches docs.* and kb.* to the KB service binding", async () => {
    expect(await (await get("https://docs.freeappstore.online/guide")).json()).toMatchObject({ binding: "KB" });
    expect(await (await get("https://kb.freeappstore.online/")).json()).toMatchObject({ binding: "KB" });
  });

  // compliance.* and submissions.* used to proxy to pages.dev projects this
  // account never owned (#459). The outbound stub answers 200 JSON for any
  // URL, so a 404 text body proves nothing was fetched.
  it("answers the retired compliance.* and submissions.* with a 404 and never proxies them", async () => {
    for (const host of ["compliance", "submissions"]) {
      const res = await get(`https://${host}.freeappstore.online/report?app=dict`, { headers: { cookie: "fas_session=secret" } });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      const body = await res.text();
      expect(body).toContain("retired");
      expect(body).not.toContain("outbound");
    }
  });

  it("does not proxy agent.* (its own Worker route serves it) nor any unknown subdomain", async () => {
    for (const host of ["agent", "nope"]) {
      const res = await get(`https://${host}.freeappstore.online/health`);
      expect(res.status).toBe(404);
      expect(await res.text()).toContain("no app registered");
    }
  });

  it("301s the retired create.* builder to the console, keeping the path", async () => {
    const res = await get("https://create.freeappstore.online/app/abc", { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://freeappstore.online/app/build/app/abc");
  });

  it("answers auth.* with a clean 404, not a 502", async () => {
    const res = await get("https://auth.freeappstore.online/");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("not a web service");
  });

  it("does not treat a custom domain's api.* as the platform API", async () => {
    const res = await get("https://api.agentcoder.space/");
    expect(res.status).toBe(404);
  });
});


describe("public root metadata", () => {
  it("fills metadata without changing app markup, noindex, or custom tags", async () => {
    const response = await get("https://seo.freeappstore.online/?utm_source=test", { headers: { "if-none-match": '"old"' } });
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
    expect(body).toContain('<title>My custom title</title>');
    expect(body).toContain('name="robots" content="index,follow"');
    expect(body).toContain('property="og:image" content="/my.png"');
    expect(body).toContain('<link rel="canonical" href="https://seo.freeappstore.online/">');
    expect(body).toContain('content="Useful &lt;app&gt; &amp; &quot;safe&quot;"');
    expect(body).toContain('const x="<title>preserved</title>";');
    expect(body.match(/name="description"/g)).toHaveLength(1);
    expect(await (await get("https://seo.freeappstore.online/private/path")).text()).not.toContain('rel="canonical"');
  });
  it("does not advertise a secondary host when the app declares another canonical", async () => {
    await env.APPS.put("apps/seo/index.html", '<html><head><link rel="canonical" href="https://custom.example/"></head><body>Public app</body></html>');
    await env.APPS.put("apps/seo/sitemap.xml", "<urlset>must remain hidden</urlset>");
    await env.APPS.put("apps/seo/robots.txt", "User-agent: *\nSitemap: must remain hidden\n");
    expect((await get("https://seo.freeappstore.online/sitemap.xml")).status).toBe(404);
    expect(await (await get("https://seo.freeappstore.online/robots.txt")).text()).toBe("User-agent: *\nAllow: /\n");
  });

  it("does not advertise an explicitly noindex root", async () => {
    await env.APPS.put("apps/seo/index.html", '<html><head><meta name="robots" content="noindex"></head><body>Private workspace</body></html>');
    await env.APPS.put("apps/seo/sitemap.xml", "<urlset>must remain hidden</urlset>");
    await env.APPS.put("apps/seo/robots.txt", "User-agent: *\nSitemap: must remain hidden\n");
    expect((await get("https://seo.freeappstore.online/sitemap.xml")).status).toBe(404);
    expect(await (await get("https://seo.freeappstore.online/robots.txt")).text()).toBe("User-agent: *\nAllow: /\n");
  });
  it("does not advertise unbuilt or unlisted apps", async () => {
    for (const slug of ["unbuilt", "dict"]) {
      await env.APPS.put(`apps/${slug}/sitemap.xml`, "<urlset>must remain hidden</urlset>");
      await env.APPS.put(`apps/${slug}/robots.txt`, "User-agent: *\nSitemap: must remain hidden\n");
      expect((await get(`https://${slug}.freeappstore.online/sitemap.xml`)).status).toBe(404);
      expect(await (await get(`https://${slug}.freeappstore.online/robots.txt`)).text()).toContain("Disallow: /");
    }
  });
});

// Google treats name/content as case-insensitive and `none` as noindex,
// nofollow. A parameter value (max-image-preview:none) is not that directive.
describe('host: fallback discovery respects app robots directives', () => {
  it.each([
    ['ordinary noindex', '<meta name="robots" content="noindex">', false],
    ['none alias', '<meta name="robots" content="none">', false],
    ['Googlebot none alias', '<meta name="googlebot" content="none">', false],
    ['mixed-case name', '<meta content="NOINDEX, follow" name="RoBoTs">', false],
    ['mixed-case Googlebot', '<META CONTENT="NoNe" NAME="GoogleBot">', false],
    ['restrictive duplicate wins', '<meta name="robots" content="noindex"><meta name="robots" content="index">', false],
    ['preview restriction only', '<meta name="robots" content="max-image-preview:none, index">', true],
    ['image restriction only', '<meta name="robots" content="noimageindex, follow">', true],
    ['other crawler', '<meta name="otherbot" content="noindex">', true],
    ['comments and scripts', '<!-- <meta name="robots" content="noindex"> --><script>const sample = \'<meta name="robots" content="none">\';</script>', true],
  ])('%s', async (_label, meta, indexable) => {
    await env.APPS.delete('apps/seo/sitemap.xml');
    await env.APPS.delete('apps/seo/robots.txt');
    await env.APPS.put('apps/seo/index.html', `<html><head>${meta}</head><body>App</body></html>`);
    for (const method of ['GET', 'HEAD']) {
      const sitemap = await get('https://seo.freeappstore.online/sitemap.xml', { method });
      const xml = await sitemap.text();
      expect(sitemap.status).toBe(indexable ? 200 : 404);
      if (method === 'HEAD') expect(xml).toBe('');
      else if (indexable) expect(xml).toContain('<loc>https://seo.freeappstore.online/</loc>');
      const robots = await get('https://seo.freeappstore.online/robots.txt', { method });
      expect(robots.status).toBe(200);
      const text = await robots.text();
      if (method === 'HEAD') expect(text).toBe('');
      else {
        expect(text).toContain('Allow: /');
        expect(text.includes('Sitemap:')).toBe(indexable);
      }
    }
  });
});

// #621: the Android companion opens apps at /?install=1.
describe("install handoff: /.fas/install.js and ?install=1", () => {
  const PWA_HTML =
    '<!doctype html><html><head><meta charset="utf-8"><link rel="manifest" href="/manifest.json"><title>PWA</title></head><body><div id="root"></div></body></html>';
  const TAG = '<script src="/.fas/install.js" defer></script>';

  beforeAll(async () => {
    const now = Date.now();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO routes (slug, zone, r2_prefix, store, hosted_on, created_at, updated_at) VALUES ('pwa', 'freeappstore.online', 'apps/pwa', 'apps', 'r2', ?, ?)",
    )
      .bind(now, now)
      .run();
    await env.APPS.put("apps/pwa/index.html", PWA_HTML);
  });

  it("serves the script on every app host, HEAD without a body", async () => {
    const res = await get("https://pwa.freeappstore.online/.fas/install.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await res.text()).toContain("beforeinstallprompt");
    const head = await get("https://dict.freeappstore.online/.fas/install.js", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("still 404s the script on a host with no app", async () => {
    expect((await get("https://nobody.freeappstore.online/.fas/install.js")).status).toBe(404);
  });

  it("injects the tag immediately before </head> only with ?install=1", async () => {
    const res = await get("https://pwa.freeappstore.online/?install=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toBeTruthy();
    expect(await res.text()).toBe(PWA_HTML.replace("</head>", `${TAG}</head>`));
  });

  it("leaves the HTML byte-identical, with its ETag and cache, without the parameter", async () => {
    for (const path of ["/", "/?install=0", "/?install", "/?other=1"]) {
      const res = await get(`https://pwa.freeappstore.online${path}`);
      expect(await res.text(), path).toBe(PWA_HTML);
      expect(res.headers.get("etag"), path).toBeTruthy();
      expect(res.headers.get("cache-control"), path).toBe("public, max-age=60, must-revalidate");
    }
  });

  it("never answers 304 to the install variant, so a cached plain page cannot stand in for it", async () => {
    const plain = await get("https://pwa.freeappstore.online/");
    const etag = plain.headers.get("etag")!;
    await plain.body?.cancel();
    expect((await get("https://pwa.freeappstore.online/", { headers: { "if-none-match": etag } })).status).toBe(304);
    const install = await get("https://pwa.freeappstore.online/?install=1", { headers: { "if-none-match": etag } });
    expect(install.status).toBe(200);
    expect(await install.text()).toContain(TAG);
  });

  it("injects on a client-side route, at the end of a document with no <head>, and not into assets", async () => {
    expect(await (await get("https://pwa.freeappstore.online/runs/42?install=1")).text()).toContain(`${TAG}</head>`);
    expect(await (await get("https://dict.freeappstore.online/?install=1")).text()).toBe(`${INDEX_HTML}${TAG}`);
    expect(await (await get("https://dict.freeappstore.online/assets/app.js?install=1")).text()).toBe(APP_JS);
  });

  it("injects once alongside the public metadata, and HEAD has no body", async () => {
    await env.APPS.put("apps/seo/index.html", "<!doctype html><html><head><title>SEO</title></head><body>App</body></html>");
    const body = await (await get("https://seo.freeappstore.online/?install=1")).text();
    expect(body.match(/\/\.fas\/install\.js/g)).toHaveLength(1);
    expect(body).toContain('<link rel="canonical" href="https://seo.freeappstore.online/">');
    expect(body.indexOf(TAG)).toBeLessThan(body.indexOf("</head>"));
    const head = await get("https://pwa.freeappstore.online/?install=1", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
});
