// Pure utility functions extracted for testability.
// These have no Cloudflare runtime dependencies.

/** Namespace agent sessions under the caller's identity (hash of the full user id). */
export async function sessionPrefix(userId?: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId ?? ""));
  const hex = [...new Uint8Array(hash).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `mcp-${hex}-`;
}

/** Pre-hash prefix (truncated id). Sessions created before the change keep working. */
export function legacySessionPrefix(userId?: string): string {
  const u = (userId ?? "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "anon";
  return `mcp-${u}-`;
}

/** Bound session ids before using them as backend or Durable Object path segments. */
export function isSessionId(sessionId: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(sessionId);
}

/** Whether a session id is in the caller's namespace and a safe URL path segment. */
export async function ownsSession(userId: string | undefined, sessionId: string): Promise<boolean> {
  if (!isSessionId(sessionId)) return false;
  return sessionId.startsWith(await sessionPrefix(userId)) || sessionId.startsWith(legacySessionPrefix(userId));
}

/** Structured audit log emitted as JSON to console (CF Worker tail / Logpush). */
export function auditLog(tool: string, userId: string | undefined, extra?: Record<string, unknown>) {
  console.log(JSON.stringify({ audit: "mcp", tool, userId: userId ?? "anon", ts: Date.now(), ...extra }));
}
