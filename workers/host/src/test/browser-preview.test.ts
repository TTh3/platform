import { describe, expect, it, vi } from "vitest";
import { isBrowserPreviewHost, serveBrowserPreview } from "../browser-preview";
import type { Env } from "../host";

const origin = `https://preview-${"a".repeat(32)}.freeappstore.online`;

function environment(release: string | null = "release-1") {
  const get = vi.fn().mockImplementation(async (key: string) => ({ body: new Response(key).body }));
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ r2_prefix: "apps/console", release }) }) }) },
    APPS: { get },
  } as unknown as Env;
  return { env, get };
}

describe("isolated browser preview origin", () => {
  it("recognizes only reserved, non-app-sized FAS hosts", () => {
    expect(isBrowserPreviewHost(new URL(origin).hostname)).toBe(true);
    for (const host of [
      "preview.freeappstore.online",
      `preview-${"a".repeat(31)}.freeappstore.online`,
      `${new URL(origin).hostname}.evil.com`,
      `preview-${"a".repeat(32)}.freegamestore.online`,
    ]) {
      expect(isBrowserPreviewHost(host)).toBe(false);
    }
  });

  it("serves only static preview assets from the console's atomic release", async () => {
    const { env, get } = environment();
    const response = await serveBrowserPreview(new Request(origin), env);
    expect(await response.text()).toBe("apps/console/.r/release-1/preview/index.html");
    expect(get).toHaveBeenCalledOnce();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    const csp = response.headers.get("content-security-policy")!;
    expect(csp).toContain("frame-ancestors https://freeappstore.online https://console.freeappstore.online");
    expect(csp).not.toContain("'unsafe-eval'");
    const js = await serveBrowserPreview(new Request(`${origin}/preview/runtime.js`), env);
    expect(js.headers.get("content-type")).toContain("javascript");
  });

  it.each(["/index.html", "/sw.js", "/preview/secret.json", "/preview/%2e%2e/index.html", "/app/build", "/preview/runtime.js/extra"])(
    "refuses arbitrary path %s",
    async (path) => {
      const { env, get } = environment();
      expect((await serveBrowserPreview(new Request(origin + path), env)).status).toBe(404);
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("handles HEAD without a body and rejects write requests", async () => {
    const { env, get } = environment(null);
    const head = await serveBrowserPreview(new Request(origin, { method: "HEAD" }), env);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(get).toHaveBeenCalledWith("apps/console/preview/index.html");
    get.mockClear();
    expect((await serveBrowserPreview(new Request(origin, { method: "POST", body: "source" }), env)).status).toBe(405);
    expect(get).not.toHaveBeenCalled();
  });

  it("does not expose other routes or claim a missing runtime is ready", async () => {
    const { env, get } = environment();
    get.mockResolvedValue(null);
    expect((await serveBrowserPreview(new Request(origin), env)).status).toBe(503);
  });
});
