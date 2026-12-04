/**
 * Storefront previews get every capability the app host grants (#284, #288).
 *
 * Owner decision (2026-10-20): the storefront preview must work too. The
 * storefront's Permissions-Policy allows each feature for itself and the
 * *.freeappstore.online app origins, and every preview iframe delegates the
 * features with `allow`. Low-risk media features are `=*` so a nested
 * YouTube/Vimeo/Spotify player can fullscreen and play DRM. That replaced
 * the #272 "mic isn't available in the preview" banner, which is retired.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(__filename), "..");
const BUILD_JS = join(ROOT, "build.js");
const HOST_TS = join(ROOT, "..", "..", "workers", "host", "src", "host.ts");


function hostConstList(name) {
  const src = readFileSync(HOST_TS, "utf8");
  const list = src.match(new RegExp(`${name} = \\[([\\s\\S]*?)\\] as const`))?.[1];
  assert.ok(list, `host.ts must export ${name}`);
  return [...list.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
}

/** The features the app host grants each app on its own origin. */
function hostFeatures() {
  return hostConstList("PERMISSIONS_POLICY_SELF");
}

/** Low-risk media features the host delegates to cross-origin embeds (#288). */
function hostEmbedFeatures() {
  return hostConstList("PERMISSIONS_POLICY_EMBED");
}

function validApp(overrides) {
  return {
    id: "valid-app",
    name: "Valid",
    category: "learning",
    icon: "&#9728;",
    iconBg: "#eff6ff",
    description: "ok",
    appUrl: "https://valid.freeappstore.online",
    repo: "freeappstore-online/valid",
    cfProject: "valid",
    type: "standalone",
    developer: "FreeAppStore",
    ...overrides,
  };
}

function runBuild(apps) {
  const tmp = mkdtempSync(join(tmpdir(), "fas-storefront-preview-"));
  const registry = join(tmp, "registry.json");
  const dist = join(tmp, "dist");
  writeFileSync(registry, JSON.stringify({ apps }, null, 2));
  execFileSync(process.execPath, [BUILD_JS], {
    cwd: ROOT,
    env: { ...process.env, FAS_OFFLINE: "1", FAS_REGISTRY_PATH: registry, FAS_DIST: dist },
    stdio: ["ignore", "ignore", "ignore"],
    timeout: 60_000,
  });
  return { tmp, dist };
}

const allowOf = (html, marker) => {
  const tag = html.match(new RegExp(`<iframe[^>]*${marker}[^>]*>`))?.[0] ?? "";
  return { tag, allow: (tag.match(/allow="([^"]*)"/)?.[1] ?? "").split("; ").filter(Boolean) };
};

test("registry lists permissions instead of the old #272 microphone flag", () => {
  const registry = JSON.parse(readFileSync(join(ROOT, "registry.json"), "utf8"));
  const byId = Object.fromEntries(registry.apps.map((app) => [app.id, app]));
  const ids = (app) => (app.permissions ?? []).map((p) => (typeof p === "string" ? p : p.name));
  for (const id of ["echoshift", "voicerecorder", "forktuner", "soundboard-pro"]) {
    assert.ok(ids(byId[id]).includes("microphone"), `${id} lists microphone`);
  }
  assert.deepEqual(ids(byId.flatbed), ["camera"], "flatbed scans with the camera, no microphone");
  assert.ok(registry.apps.every((app) => !("microphone" in app)), "the microphone flag is gone");
});

test("preview iframes delegate every host capability, and the storefront policy lets them through", () => {
  const features = hostFeatures();
  const embed = hostEmbedFeatures();
  const embedSet = new Set(embed);
  const expectedAllow = features.map((f) => (embedSet.has(f) ? `${f} *` : f));
  assert.ok(features.includes("microphone") && features.length > 20, "host feature list parsed");
  assert.ok(!features.includes("payment"), "the host never grants payment (#289)");
  assert.deepEqual(
    embed,
    ["autoplay", "clipboard-write", "encrypted-media", "fullscreen", "gamepad", "picture-in-picture"],
    "host media-embed list (#288)",
  );
  const { tmp, dist } = runBuild([
    validApp({ id: "echoshift", name: "echoshift", appUrl: "https://echoshift.freeappstore.online", microphone: true }),
    validApp({ id: "calculator", name: "Calculator", appUrl: "https://calculator.freeappstore.online" }),
  ]);
  try {
    const listing = readFileSync(join(dist, "apps", "echoshift.html"), "utf8");
    const indexHtml = readFileSync(join(dist, "index.html"), "utf8");
    const quality = readFileSync(join(dist, "quality.html"), "utf8");
    const headers = readFileSync(join(dist, "_headers"), "utf8");

    // Listing page and homepage split-pane preview.
    for (const [name, frame] of [
      ["listing", allowOf(listing, 'src="https://echoshift')],
      ["homepage", allowOf(indexHtml, 'id="previewFrame"')],
    ]) {
      assert.deepEqual(frame.allow, expectedAllow, `${name} preview must delegate exactly the host features`);
      // Without allow-same-origin the framed app gets an opaque origin, which
      // never matches the delegation allowlist (and loses its own storage).
      assert.match(frame.tag, /sandbox="[^"]*allow-same-origin/, `${name} preview keeps allow-same-origin`);
    }

    // /quality frames are built client-side from the embedded registry.
    const qualityData = JSON.parse(quality.match(/id="q-registry">([^<]*)</)[1]);
    assert.deepEqual(qualityData.previewAllow.split("; "), expectedAllow, "quality frames delegate the host features");
    assert.match(readFileSync(join(ROOT, "quality.js"), "utf8"), /allow="\$\{esc\(loadRegistry\(\)\.previewAllow/);

    // Storefront policy: each feature for self + app origins, except #288
    // media features which are `=*` so a nested YouTube player can
    // fullscreen. Topics API and payments blocked (#289).
    const pp = headers.match(/Permissions-Policy: ([^\n]*)/)?.[1] ?? "";
    const ppEntries = pp.split(", ");
    for (const f of features) {
      if (embedSet.has(f)) {
        assert.ok(ppEntries.includes(`${f}=*`), `storefront policy must wildcard ${f} for nested media (#288)`);
      } else {
        assert.ok(ppEntries.includes(`${f}=(self "https://*.freeappstore.online")`), `storefront policy must allow ${f}`);
      }
    }
    assert.deepEqual(ppEntries.filter((e) => e.endsWith("=()")), ["browsing-topics=()", "payment=()"]);
    for (const [name, frame] of [["listing", allowOf(listing, 'src="https://echoshift')], ["homepage", allowOf(indexHtml, 'id="previewFrame"')]]) {
      assert.ok(!frame.allow.includes("payment"), `${name} preview must not delegate payment`);
    }

    // The #272 banner is retired; the Open in new tab link stays.
    for (const html of [listing, indexHtml]) {
      assert.ok(!html.includes("preview-banner"), "no capability banner");
      assert.ok(!html.includes("isn't available in the preview"), "no 'not available in the preview' copy");
    }
    assert.match(
      listing,
      /<a class="app-cta" href="([^"]+)" target="_blank" rel="noopener">Open in new tab[^]*?<span class="app-cta-url">\1<\/span><\/a>/,
      "The launch button must show the same URL it opens in a new tab",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
