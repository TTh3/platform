/**
 * MCP safety layer — least-privilege scopes, permission gating, dry-run,
 * destructive confirmation, and a user-scoped KV audit trail.
 *
 * Vendored from the PAGS MCP (pags/platform/workers/mcp/src/safety.ts) per the
 * workspace "vendor, don't depend" rule. Keep in sync across stores by hand.
 * Self-contained: defines its own text/jsonText helpers (FAS MCP has no http.ts).
 */

export type McpEnv = {
  OAUTH_KV?: KVNamespace;
  MCP_READ_ONLY?: string;
};

export type TextResult = { content: { type: "text"; text: string }[]; isError?: boolean; _meta?: Record<string, unknown> };

export const text = (value: string): TextResult => ({
  content: [{ type: "text" as const, text: value }],
});

export const jsonText = (value: unknown): TextResult => text(JSON.stringify(value, null, 2));

export const MCP_SCOPES = ["read", "write", "runtime", "destructive", "app_read", "app_write", "app_destructive"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export interface SafetyContext {
  env: McpEnv;
  subject?: string;
  scopes?: string[] | null;
  readOnly?: boolean;
}

/** Legacy defaults for contexts predating recorded scopes. Never app-data access. */
const DEFAULT_SCOPES: McpScope[] = ["read", "write", "runtime"];

/** Effective token scopes: explicit empty/unknown scopes grant nothing. */
export function parseScopes(value: string | string[] | null | undefined): McpScope[] {
  if (value === undefined || value === null) return [...DEFAULT_SCOPES];
  const parts = Array.isArray(value) ? value : value.split(/[,\s]+/);
  const scopes = parts.filter((part): part is McpScope => (MCP_SCOPES as readonly string[]).includes(part));
  return Array.from(new Set(scopes));
}

/** Human consent preserves the existing builder-only no-scope onboarding.
 * This helper must never authorize an effective access token. */
export function parseConsentScopes(value: string | string[] | null | undefined): McpScope[] {
  const scopes = parseScopes(value);
  return scopes.length ? scopes : [...DEFAULT_SCOPES];
}

/** A context with no recorded scopes (null/undefined) gets DEFAULT_SCOPES via
 *  parseScopes — never all scopes. */
export function hasScope(ctx: SafetyContext, scope: McpScope): boolean {
  return parseScopes(ctx.scopes ?? null).includes(scope);
}

/** Gate a tool by scope + read-only mode. Audits denials. Returns a denial
 *  TextResult to return early, or null when permitted. */
export async function requirePermission(
  ctx: SafetyContext,
  scope: McpScope,
  tool: string,
  input?: Record<string, unknown>,
): Promise<TextResult | null> {
  const readOnly = ctx.readOnly || ctx.env.MCP_READ_ONLY === "1";
  if (scope !== "read" && readOnly) {
    await audit(ctx, { tool, action: "denied", reason: "read_only", requiredScope: scope, input });
    return { ...text(`Error: ${tool} requires ${scope} permission, but MCP is in read-only mode.`), isError: true };
  }
  if (!hasScope(ctx, scope)) {
    await audit(ctx, {
      tool,
      action: "denied",
      reason: "missing_scope",
      requiredScope: scope,
      scopes: ctx.scopes ?? null,
      input,
    });
    return {
      ...text(`Error: ${tool} requires MCP scope "${scope}". Reconnect with that scope or use a token that allows it.`),
      isError: true,
    };
  }
  return null;
}

/** Return (and audit) a dry-run preview without performing the action. */
export async function dryRun(
  ctx: SafetyContext,
  tool: string,
  action: string,
  input: Record<string, unknown>,
  wouldDo: unknown,
): Promise<TextResult> {
  const body = { dryRun: true, tool, action, wouldDo };
  await audit(ctx, { tool, action: "dry_run", input, result: body });
  return jsonText(body);
}

/**
 * KV lists keys in ascending order and applies `limit` before we see them, so
 * keys carry an inverted timestamp: the first page of a listing is the newest
 * events. (An ISO-timestamp key returned the OLDEST `limit` events.)
 */
const AUDIT_PREFIX = "auditlog";
const MAX_TS = 9_999_999_999_999;

export function auditKey(subject: string, nowMs: number, id: string): string {
  return `${AUDIT_PREFIX}:${subject}:${String(MAX_TS - nowMs).padStart(13, "0")}:${id}`;
}

/** Append a redacted audit event to KV, keyed per user (subject), 90-day TTL. */
export async function audit(ctx: SafetyContext, event: Record<string, unknown>): Promise<void> {
  if (!ctx.env.OAUTH_KV || !ctx.subject) return;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const key = auditKey(ctx.subject, nowMs, crypto.randomUUID());
  await ctx.env.OAUTH_KV.put(key, JSON.stringify({ time: now, subject: ctx.subject, ...(redact(event) as Record<string, unknown>) }), {
    expirationTtl: 90 * 86_400,
  });
}

/** Read the authenticated user's recent audit events, newest first. */
export async function listAuditEvents(ctx: SafetyContext, limit = 50): Promise<unknown[]> {
  if (!ctx.env.OAUTH_KV || !ctx.subject) return [];
  const safeLimit = Math.max(1, Math.min(200, limit));
  const listed = await ctx.env.OAUTH_KV.list({ prefix: `${AUDIT_PREFIX}:${ctx.subject}:`, limit: safeLimit });
  const rows = await Promise.all(
    listed.keys.map(async (key) => {
      const raw = await ctx.env.OAUTH_KV?.get(key.name);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return { raw };
      }
    }),
  );
  return rows.filter((row) => row !== null);
}

/** Redact secret-looking keys and truncate long strings before persisting. */
function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[truncated]";
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}...` : value;
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (!value || typeof value !== "object") return value;

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (/token|secret|password|credential|authorization/i.test(key)) {
      out[key] = "[redacted]";
    } else {
      out[key] = redact(item, depth + 1);
    }
  }
  return out;
}
