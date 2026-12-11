import { contentType, type Env, resolveRoute, servedPrefix } from "./host";

/** Longer than a valid app slug: browser previews cannot take over a published app. */
export function isBrowserPreviewHost(host: string): boolean {
  return /^preview-[a-f0-9]{32}\.freeappstore\.online$/.test(host.toLowerCase());
}

const PREVIEW_CSP = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval' https://esm.sh https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https:",
  "font-src 'self' data: https:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "connect-src 'self' blob: https: wss:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "frame-ancestors https://freeappstore.online https://console.freeappstore.online",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

/** Static runtime only; source and account credentials are never stored or served here. */
export async function serveBrowserPreview(request: Request, env: Env): Promise<Response> {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Security-Policy": PREVIEW_CSP,
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  });
  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    return new Response("Method not allowed", { status: 405, headers });
  }
  const path = new URL(request.url).pathname;
  const asset = path === "/" ? "/preview/index.html" : path;
  // Never proxy app paths, service workers, console HTML, auth, or arbitrary R2 keys.
  if (!["/preview/index.html", "/preview/runtime.js", "/preview/files.js"].includes(asset)) {
    return new Response("Preview asset not found", { status: 404, headers });
  }
  const consoleRoute = await resolveRoute(env.DB, "console.freeappstore.online");
  if (consoleRoute?.r2_prefix !== "apps/console") {
    return new Response("Preview is not available yet", { status: 503, headers });
  }
  const object = await env.APPS.get(`${servedPrefix(consoleRoute)}${asset}`);
  if (!object) return new Response("Preview is not available yet", { status: 503, headers });
  headers.set("Content-Type", contentType(asset));
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
