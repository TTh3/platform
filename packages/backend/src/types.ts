export interface Env {
  /** Hosted runtime relay is opt-in pending the cost and functional release gates. */
  RUNTIME_ENABLED?: string;
  RUNTIME_DAILY_ADMISSIONS?: string;
  RUNTIME_ADMISSIONS?: DurableObjectNamespace;
  RUNTIME_RATE?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  APP_RUNTIME?: DurableObjectNamespace;
  DB: D1Database;
  SPEECH_RATE?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ROOM: DurableObjectNamespace;
  /** Opt-in private account/device relay; never stores app content. */
  ACCOUNT_LIVE: DurableObjectNamespace;
  /**
   * Optional R2 bucket for daily D1 backups. Bound only when R2 is
   * enabled on the CF account; the daily cron skips the backup if
   * this binding is missing.
   */
  BACKUPS?: R2Bucket;
  /**
   * R2 bucket holding deployed app assets. The host Worker serves app
   * content from here; the backend reads VCQA quality reports and badges
   * for the /v1/apps/:id/quality endpoint.
   */
  APPS_BUCKET?: R2Bucket;
  /** Small user photos, automatically expired by a 90-day R2 lifecycle. */
  UPLOADS?: R2Bucket;
  /** Community generation (#727): quarantine `q/` (7-day lifecycle) and write-once artifacts `a/`. */
  GENERATED?: R2Bucket;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Apple Sign In — Service ID (client_id), Team ID, Key ID, and PKCS#8 private key. */
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  /** Base64-encoded PKCS#8 private key (the .p8 file content, base64'd for env var storage). */
  APPLE_PRIVATE_KEY?: string;
  /**
   * Native Cloudflare Email Service binding for transactional email.
   * Optional in the type so local development can boot without it; email
   * routes return 503 until the production Worker binding is configured.
   */
  EMAIL?: SendEmail;
  SESSION_SIGNING_KEY: string;
  /** Ops-managed JSON of enabled, salted password verifiers for the two fixed store-review identities. */
  REVIEWER_ACCOUNTS?: string;
  /**
   * Master key-encryption-key for the app-secret proxy. 32 random bytes,
   * base64-encoded. Set with: `wrangler secret put APP_SECRET_KEK`.
   * Optional only so the Worker can boot without it in dev; the secret
   * routes will 503 if unset.
   */
  APP_SECRET_KEK?: string;
  /**
   * Client secret of the `freeappstore-backend` OAuth client registered at ProAgentStore
   * (#942). Without it the connect route answers 503 `not_configured`.
   * Set with `~/dev/ops/bin/ops put pags FAS_OAUTH_CLIENT_SECRET` (same value as on proagentstore-mcp).
   */
  FAS_OAUTH_CLIENT_SECRET?: string;
  /**
   * Service binding to the admin Worker. When present (production), /v1/publish
   * calls admin's /api/provision via env.ADMIN.fetch — direct worker-to-worker,
   * no CF edge round-trip, no CF Access gate (intentional: both are trusted
   * internal). Replaced the earlier ADMIN_API_BASE + service-token approach
   * which was hitting 522 due to edge loop detection between two CF Workers
   * on the same custom-domain zone.
   */
  ADMIN?: Fetcher;
  /**
   * Provisioning control-plane token shared ONLY with the admin Worker
   * (freeappstore-admin). Authenticates both directions: backend→admin
   * (/api/provision) and admin→backend (/v1/internal analytics callbacks).
   * Managed from the private SOPS secrets repo (`serge-ivo/ops`) and synced
   * to both Workers on rotation/touch. Internal routes 403 when unset.
   */
  ADMIN_PROVISION_TOKEN?: string;
  /**
   * Separate token for cross-store app registration (PAS → FAS
   * /v1/internal/register-app). Distinct from ADMIN_PROVISION_TOKEN so a PAS
   * compromise can't reach the provisioning plane.
   */
  CROSS_STORE_REGISTER_TOKEN?: string;
  /**
   * Workers Analytics Engine dataset binding. Each page-view from the
   * `/v1/analytics.js` loader writes one row; per-app rollups + the
   * `/v1/apps/:id/analytics/stats` dashboard query against this dataset
   * via CF's SQL API. Optional — analytics still works without it (CF Web
   * Analytics + BYO tags), but the in-platform dashboard returns "no data".
   */
  ANALYTICS?: AnalyticsEngineDataset;
  /**
   * CF API token with read access to Workers Analytics Engine ('Workers
   * Tail Logs:Read' + 'Account Analytics:Read'). Used by the stats endpoint
   * to query the dataset via the SQL API. Without it, /stats returns 503.
   */
  CF_ANALYTICS_API_TOKEN?: string;
  /** CF account ID; needed for the Analytics Engine SQL API endpoint. */
  CF_ACCOUNT_ID?: string;
  /**
   * Comma-separated GitHub logins (e.g. "serge-ivo,other-admin") allowed to
   * call admin-only endpoints, e.g. /v1/analytics/admin/platform and
   * /v1/analytics/admin/apps, which aggregate across all apps. Optional; when
   * unset, no user is admin and admin endpoints 403. Set via `wrangler secret put ADMIN_GITHUB_LOGINS`.
   */
  ADMIN_GITHUB_LOGINS?: string;
  /** Comma-separated platform user ids allowed to call admin-only endpoints. */
  ADMIN_USER_IDS?: string;
  /**
   * VAPID key pair for Web Push (`fas.push`, #145): one platform pair, base64url
   * (public = uncompressed P-256 point, private = the `d` scalar). Optional so
   * the Worker boots without them; GET /v1/push/vapid-public-key returns 503
   * while VAPID_PUBLIC_KEY is unset. Subscriptions can still be stored.
   */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** Platform-funded AI provider keys used by complimentary VibeCode grants. */
  COMP_KEY_OPENAI?: string;
  COMP_KEY_ANTHROPIC?: string;
  COMP_KEY_GOOGLE?: string;
}

export interface SessionPayload {
  uid: string;
  /** Optional display/login claim from external credential issuers. */
  login?: string;
  /** Platform-level roles: 'user', 'creator', 'admin'. */
  roles?: string[];
  /** Per-app roles assigned by app creators: { appId: ['moderator', ...] }. */
  appRoles?: Record<string, string[]>;
  /**
   * Audience (#495): the app id the session was delivered to, or `console`
   * for the first-party surfaces (storefront, console, admin, MCP, CLI).
   * Absent on sessions minted before #495 — `requireUser` treats those as
   * `legacy` (see lib/auth.ts).
   */
  aud?: string;
  /** Issuer: `fas` on sessions this backend mints (#463). Absent on older ones; any other value is refused. */
  iss?: string;
  /** Random per-session id, for audit logs and future per-session revocation. */
  sid?: string;
  iat: number;
  exp: number;
}
