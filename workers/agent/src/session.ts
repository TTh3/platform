/** Durable Object: one instance per agent session.
 *  Stores conversation history, virtual filesystem, token usage, deploy status. */

import { activityPayload, readActivity } from "../../../packages/cli/src/lib/agent-activity";
import { failedToolResult, publicEvent, publicHistory, toolResultEvent } from "./activity";
import {
  addUsage,
  appendStallNudge,
  collectUsage,
  emptyNoOutputError,
  MAX_LOOPS,
  MAX_RATE_LIMIT_RETRIES,
  type PreparedTurn,
  prepareTurn,
  readOnlyStallAction,
  runAgentStep,
  type SessionContext,
  STALL_VISIBLE_ERROR,
  stepDelayMs,
  UNFINISHED_NUDGE,
  UNFINISHED_VISIBLE_ERROR,
  unfinishedTask,
} from "./agent";
import type { StoreConfig } from "./config";
import { getConfig } from "./config";
import { corsHeaders, json } from "./cors";
import type { DeployEnv, DeployStatus } from "./deploy";
import { sessionDiagnostics } from "./diagnostics";
import type { Env } from "./index";
import { editAccess, executeInfraTool, readAppOwner } from "./infra-exec";
import { AI_SOURCES, type AIConfig, type AiSource, type Message, type TokenUsage, type ToolCall, type ToolResult } from "./providers/types";
import { type PushSubscription, sendWebPush } from "./push";
import {
  actionLimitNotice,
  continuationPrompt,
  MAX_FAILED_DEPLOYMENTS,
  MAX_INFRA_FOLLOWUPS,
  MAX_MODEL_STEPS,
  REPAIR_ATTEMPT_LIMIT,
  REPAIR_UNRESOLVED,
  trackRepair,
} from "./repair";
import { fetchRepoFiles } from "./repo-import";
import { APP_ARCHETYPES, type AppArchetype, type AppPreset, applyCapabilitiesToTemplate, getTemplateFiles } from "./template";
import { boundedToolOutput } from "./tool-output";
import { type PreviewDiagnostics, parsePreviewDiagnostics, previewFiles, workspaceRevision } from "./workspace";
import { patchWorkspace } from "./workspace-patch";

interface ErrorEntry {
  timestamp: string;
  source: string;
  message: string;
}

const MAX_MESSAGES = 200;
/** Stored transcript size. The whole session is one storage value (2 MB limit)
 *  that also holds up to 2 x 750 KB of files, and a write_file call carries the
 *  file body. The model is sent at most 80k characters of history anyway (#599). */
const MAX_MESSAGE_CHARS = 400_000;
const EMPTY_REPLY_ERROR = "The model stopped without a reply. Send a message to continue.";

/** How many of the oldest messages to drop to fit both caps. The newest is always kept. */
export function excessMessages(messages: Message[]): number {
  let drop = Math.max(0, messages.length - MAX_MESSAGES);
  let chars = 0;
  for (let i = messages.length - 1; i >= drop; i--) {
    chars += JSON.stringify(messages[i]).length;
    if (chars > MAX_MESSAGE_CHARS && i < messages.length - 1) {
      drop = i + 1;
      break;
    }
  }
  return drop;
}

function capMessages(session: { messages: Message[] }): number {
  const drop = excessMessages(session.messages);
  if (drop > 0) session.messages = session.messages.slice(drop);
  return drop;
}
/** Files a session tracks. Matches the import cap (IMPORT_MAX_FILES); storage
 *  is bounded by the import byte cap, not by this count. */
const MAX_FILES = 200;
const MAX_ERRORS = 50;

interface DeployLogEntry {
  timestamp: string;
  phase: string;
  detail: string;
}

interface SessionState {
  messages: Message[];
  files: Record<string, string>;
  previewDiagnostics?: PreviewDiagnostics;
  baselineFiles: Record<string, string>;
  /** Cumulative tokens the providers reported for this session (#16). */
  tokenUsage: TokenUsage;
  /** What the latest turn used and who paid for it (#16). Never a key value. */
  aiProvider?: string | null;
  aiModel?: string | null;
  aiSource?: AiSource | null;
  deployStatus: DeployStatus | null;
  deployLog: DeployLogEntry[];
  appId: string | null;
  appName: string | null;
  errors: ErrorEntry[];
  ownerId: string | null;
  /** GitHub login: the identity `apps.owner_login` is checked against. */
  ownerLogin: string | null;
  /** ownerLogin was bound from the verified githubLogin only (#560). */
  ownerLoginVerified?: boolean;
  /** Holds the platform `admin` role, which may open and update any app (#12). */
  ownerIsAdmin?: boolean;
  tokenHash: string | null;
  tokenValidatedAt: number | null;
  /** Audience of the cached token (#495). A hash cached before #495 has none and is re-validated. */
  tokenAud?: string;
  sessionId: string | null;
  /** Only a newly generated platform scaffold may receive bounded package preparation. */
  freshTemplate?: boolean;
  preset?: AppPreset;
  archetype?: AppArchetype;
}

function canPrepareFreshCapabilityPackages(session: Pick<SessionState, "freshTemplate" | "appId">): boolean {
  return session.freshTemplate === true && session.appId === null;
}

const TOKEN_REVALIDATE_MS = 30 * 60 * 1000; // Re-verify token every 30 min

// ── Alarm-driven build loop (#41) ──
//
// A chat turn does not run as one long invocation.
// /chat persists a PendingTurn and arms an alarm; each alarm() runs ONE step
// (one model round-trip, or one infra tool), persists the result, and re-arms.
// A closed tab, an evicted DO or a transient upstream error loses at most the
// step in flight. Events go to a storage-backed log that the /chat stream
// relays, so a connected client still sees the build live.

/** An LLM step with no progress for this long is a stall (hung upstream). */
export const STALL_THRESHOLD_MS = 180_000;
/** Infra steps poll a GitHub Actions deploy for up to ~2.5 min on their own,
 *  so they get a longer budget before being called stalled. */
export const INFRA_STALL_THRESHOLD_MS = 600_000;
/** How long a /chat stream keeps relaying events before handing off to polling. */
const RELAY_MAX_MS = 15 * 60 * 1000;
const RELAY_POLL_MS = 300;
const MAX_TURN_EVENTS = 200;
const LATEST_TURN_ID_KEY = "latestTurnId";

type TurnPhase = "main" | "main-infra" | "followup" | "followup-infra";
/** aiSource is set by the worker entry (index.ts), never by the client. */
type ChatBody = { preset?: AppPreset; message: string; aiConfig: AIConfig; archetype?: AppArchetype; aiSource?: AiSource };

export interface PendingTurn {
  turnId: string;
  message: string;
  /** Includes the resolved API key; the record is deleted when the turn ends. */
  aiConfig: AIConfig;
  /** Caller's bearer token, needed by infra tools; deleted with the turn. */
  authHeader?: string;
  phase: TurnPhase;
  /** Which MAX_LOOPS iteration of the current LLM phase runs next. */
  loopIndex: number;
  retries: number;
  /** Index in session.messages where the current LLM phase's messages begin. */
  messagesCursor: number;
  /** Model-facing message list for the current LLM phase. */
  prepared: PreparedTurn | null;
  /** Messages produced by the current LLM phase (starts with its user prompt). */
  newMessages: Message[];
  anyToolCalls: boolean;
  /** Set once the #37 read-only-stall nudge has been sent in this LLM phase. */
  nudged?: boolean;
  infraQueue: ToolCall[];
  infraResults: ToolResult[];
  /** Follow-up rounds already started in this turn. */
  followups?: number;
  /** Turn-wide model budget survives diagnostic infra phase transitions. */
  totalSteps?: number;
  deploymentRequested?: boolean;
  repairPending?: boolean;
  failedDeployments?: number;
  repairNudged?: boolean;
  /** True once the main phase's messages are committed. */
  turnSaved: boolean;
  /** Date.now() at the last completed step. */
  heartbeat: number;
  startedAt: number;
}

interface TurnEventLog {
  startedAt?: number;
  completedAt?: number;
  turnId: string;
  nextSeq: number;
  events: { seq: number; type: string; data: string; timestamp?: number }[];
}

/** A provider StreamEvent, or a session-level event such as deploy_status. */
type TurnEvent = { type: string; data: string; timestamp?: number };

class StallError extends Error {}

function parseAppArchetype(value: unknown): AppArchetype | undefined {
  return typeof value === "string" && APP_ARCHETYPES.includes(value as AppArchetype) ? (value as AppArchetype) : undefined;
}

function parseStarterPreset(value: unknown): AppPreset | undefined {
  return value === "standalone" || value === "connected" ? value : undefined;
}

function turnEventsKey(turnId: string): string {
  return `turnEvents:${turnId}`;
}

/** Reject once nothing has progressed for `ms`. A step that keeps emitting
 *  (a long streamed reply) is not stalled, however long it runs (#599). */
function withIdleTimeout<T>(p: Promise<T>, ms: number, lastProgress: () => number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    const check = () => {
      const remaining = lastProgress() + ms - Date.now();
      if (remaining <= 0) reject(new StallError(message));
      else timer = setTimeout(check, remaining);
    };
    timer = setTimeout(check, ms);
  });
  return Promise.race([p, stalled]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function scrubber(aiConfig: AIConfig): (s: string) => string {
  const apiKey = aiConfig.apiKey;
  return (s) => (apiKey && apiKey.length > 8 ? s.replaceAll(apiKey, "[REDACTED]") : s);
}

/** Extract a human-readable detail string from a deploy status event. */
function deployStatusDetail(status: DeployStatus): string {
  switch (status.phase) {
    case "provisioning": {
      const last = status.steps[status.steps.length - 1];
      return last ? `${last.name}: ${last.status} — ${last.detail}` : "Starting...";
    }
    case "pushing":
      return `Pushing code: ${status.progress}`;
    case "building":
      return `Building: ${status.deployUrl}`;
    case "live":
      return `Live at ${status.appUrl}`;
    case "error":
      return status.error;
  }
}

export class AgentSession implements DurableObject {
  private state: DurableObjectState;
  private env: Env;
  private config: StoreConfig;
  private session: SessionState | null = null;
  /** Alarm path: events emitted since the last flush to storage. */
  private eventBuffer: { turnId: string; events: TurnEvent[]; lastFlush: number } | null = null;
  /** Date.now() at the running step's last emitted event. */
  private lastProgressAt = 0;
  /** Turns ended (stall, /reset) while a step was still in flight. That step
   *  cannot be cancelled, so it must not write anything when it returns (#599). */
  private abandonedTurns = new Set<string>();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    this.config = getConfig(env.STORE);
  }

  private freshSession(overrides?: Partial<SessionState>): SessionState {
    const archetype = overrides?.archetype;
    const preset = overrides?.preset === "connected" ? "connected" : "standalone";
    const templateFiles = getTemplateFiles(this.config, archetype, preset);
    return {
      messages: [],
      files: { ...templateFiles },
      baselineFiles: { ...templateFiles },
      tokenUsage: { input: 0, output: 0 },
      deployStatus: null,
      deployLog: [],
      appId: null,
      appName: null,
      errors: [],
      ownerId: null,
      ownerLogin: null,
      tokenHash: null,
      tokenValidatedAt: null,
      sessionId: null,
      freshTemplate: true,
      archetype,
      preset,
      ...overrides,
    };
  }

  private applyArchetypeToEmptySession(session: SessionState, archetype: AppArchetype | undefined, preset?: AppPreset): boolean {
    if (!archetype && !preset) return false;
    if (session.messages.length > 0 || session.appId) return false;
    const selectedPreset = preset ?? session.preset ?? "standalone";
    const selectedArchetype = archetype ?? session.archetype;
    if (session.archetype === selectedArchetype && session.preset === selectedPreset) return false;
    // Combine metadata and body selections only while generated files remain pristine.
    if (JSON.stringify(session.files) !== JSON.stringify(session.baselineFiles)) return false;
    session.archetype = selectedArchetype;
    session.preset = selectedPreset;
    session.files = { ...getTemplateFiles(this.config, selectedArchetype, selectedPreset) };
    session.baselineFiles = { ...session.files };
    return true;
  }

  private async load(): Promise<SessionState> {
    if (this.session) return this.session;
    const stored = await this.state.storage.get<SessionState>("session");
    // A fresh session stays in memory until something saves it (binding its
    // owner does). Persisting it here let any unauthenticated request create a
    // stored session for any id (#741).
    this.session = stored ?? this.freshSession();
    // Migrate old sessions
    if (!this.session.errors) this.session.errors = [];
    if (!this.session.deployLog) this.session.deployLog = [];
    if (!this.session.tokenUsage) this.session.tokenUsage = { input: 0, output: 0 };
    if (this.session.ownerId === undefined) this.session.ownerId = null;
    if (this.session.ownerLogin === undefined) this.session.ownerLogin = null;
    if (this.session.tokenHash === undefined) this.session.tokenHash = null;
    if (this.session.tokenValidatedAt === undefined) this.session.tokenValidatedAt = null;
    if (this.session.sessionId === undefined) this.session.sessionId = null;
    this.session.archetype = parseAppArchetype(this.session.archetype);
    this.session.preset = this.session.preset === "connected" ? "connected" : "standalone";
    if (!this.session.baselineFiles)
      this.session.baselineFiles = { ...getTemplateFiles(this.config, this.session.archetype, this.session.preset) };
    return this.session;
  }

  private async save(): Promise<void> {
    if (this.session) {
      await this.state.storage.put("session", this.session);
    }
  }

  /** Validate Bearer token, bind session to user on first authenticated call. */
  private async validateAuth(
    request: Request,
    requireAuth: boolean,
    bindSession = true,
  ): Promise<{ userId: string | null; error: Response | null }> {
    const authHeader = request.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      if (requireAuth) {
        return { userId: null, error: json({ error: "Authorization required" }, 401, request, this.config.domain) };
      }
      return { userId: null, error: null };
    }

    const token = authHeader.slice(7);
    const session = await this.load();

    // If we already have an owner and the token hash matches, check TTL
    // ownerLoginVerified: a session bound before #560 may hold a display name
    // as its owner login, so it revalidates once instead of using the cache.
    if (session.ownerId && session.tokenHash && session.tokenAud === "console" && session.ownerLoginVerified) {
      const hash = await hashToken(token);
      if (hash === session.tokenHash) {
        const age = session.tokenValidatedAt ? Date.now() - session.tokenValidatedAt : Infinity;
        if (age < TOKEN_REVALIDATE_MS) {
          return { userId: session.ownerId, error: null };
        }
        // TTL expired — fall through to re-validate
      }
    }

    // Validate token against the platform API. api.freeappstore.online is a
    // route-mapped Worker on this zone, so a plain same-zone fetch() would
    // bypass it — go through the PLATFORM service binding (host is ignored for
    // bound calls; only the path matters). Fall back to the public URL only
    // when the binding is absent (e.g. local dev / cross-zone).
    const res = this.env.PLATFORM
      ? await this.env.PLATFORM.fetch("https://backend/v1/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        })
      : await fetch("https://api.freeappstore.online/v1/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        });

    if (!res.ok) {
      return { userId: null, error: json({ error: "Invalid auth token" }, 401, request, this.config.domain) };
    }

    const user = (await res.json()) as { id: string; login: string; githubLogin?: string; roles?: string[]; aud?: string };

    // This session writes to repos with the platform GITHUB_TOKEN on the
    // user's behalf, so only a first-party (console) session may drive it — a
    // token an app received is scoped to that app, and a pre-#495 token has no
    // audience at all (#495).
    if (user.aud !== "console") {
      return { userId: null, error: json({ error: "console session required" }, 401, request, this.config.domain) };
    }

    if (session.ownerId && session.ownerId !== user.id) {
      return { userId: null, error: json({ error: "Session belongs to another user" }, 403, request, this.config.domain) };
    }

    // Existing-only reads/patches authenticate without creating owner metadata
    // or refreshing stored token caches as a side effect.
    if (!bindSession) return { userId: user.id, error: null };

    // Bind or refresh session auth
    session.ownerId = user.id;
    // App ownership is a GitHub login (the backend checks githubLogin
    // everywhere). `login` is the display name for Google/Apple/email users,
    // which they choose, so it must never stand in for one (#12, #560): an
    // account without a GitHub login owns no app.
    session.ownerLogin = user.githubLogin || null;
    session.ownerLoginVerified = true;
    session.ownerIsAdmin = user.roles?.includes("admin") ?? false;
    session.tokenHash = await hashToken(token);
    session.tokenAud = user.aud;
    session.tokenValidatedAt = Date.now();
    await this.save();

    return { userId: user.id, error: null };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, this.config.domain) });
    }

    try {
      return await this.routeRequest(request, path, url);
    } catch (err) {
      console.error("Session error:", err);
      return json({ error: "Internal server error" }, 500, request, this.config.domain);
    }
  }

  // Capture session ID from the worker entry (needed for D1 writes)
  private async captureSessionMetadata(request: Request, url: URL): Promise<void> {
    const headerSessionId = request.headers.get("X-Session-Id");
    if (headerSessionId) {
      const requestedArchetype = parseAppArchetype(request.headers.get("X-App-Archetype") ?? url.searchParams.get("archetype"));
      const requestedPreset = parseStarterPreset(request.headers.get("X-App-Preset") ?? url.searchParams.get("preset"));
      const session = await this.load();
      let changed = false;
      if (!session.sessionId) {
        session.sessionId = headerSessionId;
        changed = true;
      }
      changed = this.applyArchetypeToEmptySession(session, requestedArchetype, requestedPreset) || changed;
      if (changed) await this.save();
    }
  }

  private async routeRequest(request: Request, path: string, url: URL): Promise<Response> {
    // Authenticate before revealing whether an existing-only target exists,
    // and never bind or scaffold an unknown session during that check.
    const existingOnly = path === "/workspace/files" || path === "/diagnostics";
    const auth = await this.validateAuth(request, true, !existingOnly);
    if (auth.error) return auth.error;
    if (existingOnly) {
      if (!(await this.state.storage.get("session"))) return json({ error: "No existing session found" }, 404, request, this.config.domain);
      const session = await this.load();
      if (!session.ownerId || session.ownerId !== auth.userId)
        return json({ error: "Session owner verification required" }, 403, request, this.config.domain);
    }
    // Only an authenticated owner may choose the starter (#741).
    if (path !== "/diagnostics" && path !== "/workspace/files") await this.captureSessionMetadata(request, url);

    const route = `${request.method} ${path}`;
    switch (route) {
      case "POST /chat":
        return this.handleChat(request);
      case "GET /live":
        return this.handleLive(request);
      case "GET /status":
        return this.handleStatus(request);
      case "GET /files":
        return this.handleListFiles(request);
      case "GET /workspace":
        return this.handleWorkspace(request);
      case "POST /workspace/files": {
        const result = await patchWorkspace(request, { state: this.state, load: () => this.load(), save: () => this.save() });
        const response = json(result.body, result.status, request, this.config.domain);
        response.headers.set("Cache-Control", "no-store");
        return response;
      }
      case "POST /workspace":
        return this.handleWorkspaceErrors(request);
      case "GET /history":
        return this.handleHistory(request);
      case "GET /diagnostics":
        return this.handleDiagnostics(request);
      case "GET /errors":
        return this.handleErrors(request);
      case "POST /import":
        return this.handleImport(request);
      case "POST /capabilities":
        return this.handleCapabilities(request);
      case "POST /reset":
        return this.handleReset(request);
      case "POST /push-subscribe":
        return this.handlePushSubscribe(request);
      default:
        return json({ error: "not found" }, 404, request, this.config.domain);
    }
  }

  /**
   * Persist a turn that failed validation before the agent ran (e.g. no API
   * key, bad provider). Without this the user's message + the error would live
   * only in the browser and get overwritten on reconnect, because /history
   * (DO-first) wouldn't know the turn happened. Every message must be saved.
   */
  private async recordErrorTurn(message: string, errorText: string): Promise<void> {
    const session = await this.load();
    session.messages.push({ role: "user", content: message.slice(0, 50_000) });
    session.messages.push({ role: "assistant", content: `Error: ${errorText}` });
    capMessages(session);
    await this.save();
    await this.syncToD1();
  }

  /** The 409 for a /chat that arrives while a turn is running, else null. */
  private async turnInProgress(request: Request): Promise<Response | null> {
    const active = await this.activePendingTurn();
    if (!active) return null;
    const session = await this.load();
    return this.jsonWithLastEventId(
      { error: "A build is already in progress.", turnId: active.turnId, status: this.computeDevStatus(session, true), liveUrl: "/live" },
      409,
      request,
      active.turnId,
      { "Retry-After": "2" },
    );
  }

  /** POST /chat — stream an agent turn via SSE */
  private async handleChat(request: Request): Promise<Response> {
    const busy = await this.turnInProgress(request);
    if (busy) return busy;
    // Validate before writing pendingTurn (early returns must not lock the session).
    const contentLength = parseInt(request.headers.get("Content-Length") || "0", 10);
    if (contentLength > 200_000) {
      return json({ error: "Request too large (max 200KB)" }, 413, request, this.config.domain);
    }

    const body = await request.json<ChatBody>().catch(() => null);
    if (!body || typeof body !== "object") {
      return json({ error: "invalid JSON body" }, 400, request, this.config.domain);
    }
    await this.recordAiSource(body);

    if (!body.message || !body.aiConfig?.provider || !body.aiConfig?.model) {
      return json({ error: "message, aiConfig.provider, and aiConfig.model are required" }, 400, request, this.config.domain);
    }
    // apiKey may be empty if the worker resolved it from the platform vault
    // and injected it into the body before forwarding to the DO.
    if (!body.aiConfig.apiKey) {
      const msg = "No API key found. Add one in Profile → AI Providers, or configure it in the platform key vault.";
      await this.recordErrorTurn(body.message, msg);
      return json({ error: msg }, 400, request, this.config.domain);
    }

    const validProviders = ["anthropic", "openai", "google", "github", "openrouter"];
    if (!validProviders.includes(body.aiConfig.provider)) {
      const msg = `Invalid provider. Use: ${validProviders.join(", ")}`;
      await this.recordErrorTurn(body.message, msg);
      return json({ error: msg }, 400, request, this.config.domain);
    }

    // Truncate message to prevent storage abuse
    if (body.message.length > 50_000) {
      body.message = body.message.slice(0, 50_000);
    }
    const requestedArchetype = parseAppArchetype(body.archetype);
    const requestedPreset = parseStarterPreset(body.preset);
    if (requestedArchetype || requestedPreset) {
      const session = await this.load();
      if (this.applyArchetypeToEmptySession(session, requestedArchetype, requestedPreset)) await this.save();
    }

    // Reading the body let other requests in: a second /chat may have started
    // a turn since the first check (#599). Nothing from here to the pendingTurn
    // write yields to another request.
    const raced = await this.turnInProgress(request);
    if (raced) return raced;

    return this.startAlarmTurn(request, body);
  }

  // ── Alarm-driven turn ──

  /** The persisted turn, if one is running. A turn whose heartbeat is older
   *  than any step budget is stale (its alarm was lost): fail it so it can't
   *  lock the session forever. */
  private async activePendingTurn(): Promise<PendingTurn | null> {
    const pending = await this.state.storage.get<PendingTurn>("pendingTurn");
    if (!pending) return null;
    if (Date.now() - pending.heartbeat > INFRA_STALL_THRESHOLD_MS) {
      await this.load();
      await this.failTurn(pending, `Build stalled — no progress for >${INFRA_STALL_THRESHOLD_MS / 1000}s`, "alarm", true);
      return null;
    }
    return pending;
  }

  private sessionContext(session: SessionState): SessionContext {
    const names = Object.keys(session.files);
    return {
      appId: session.appId,
      appName: session.appName,
      fileCount: names.length,
      fileList: names.sort().join(", "),
      freshTemplate: canPrepareFreshCapabilityPackages(session),
    };
  }

  /** /chat: persist the turn, arm the alarm, relay events. */
  private async startAlarmTurn(request: Request, body: { message: string; aiConfig: AIConfig }): Promise<Response> {
    const session = await this.load();
    const previewErrors = session.previewDiagnostics?.errors;
    const history = session.messages.slice();
    session.messages.push({ role: "user", content: body.message });
    capMessages(session);
    await this.save();

    const now = Date.now();
    const pending: PendingTurn = {
      turnId: crypto.randomUUID(),
      message: body.message,
      aiConfig: body.aiConfig,
      authHeader: request.headers.get("Authorization") || undefined,
      phase: "main",
      loopIndex: 0,
      retries: 0,
      messagesCursor: session.messages.length - 1,
      prepared: prepareTurn(body.aiConfig, history, body.message, this.config, { ...this.sessionContext(session), previewErrors }),
      newMessages: [{ role: "user", content: body.message }],
      anyToolCalls: false,
      infraQueue: [],
      infraResults: [],
      turnSaved: false,
      heartbeat: now,
      startedAt: now,
    };
    const previousTurnId = await this.state.storage.get<string>(LATEST_TURN_ID_KEY);
    if (previousTurnId && previousTurnId !== pending.turnId) await this.state.storage.delete(turnEventsKey(previousTurnId));
    await this.state.storage.put("pendingTurn", pending);
    await this.state.storage.put(LATEST_TURN_ID_KEY, pending.turnId);
    await this.state.storage.put(turnEventsKey(pending.turnId), {
      turnId: pending.turnId,
      startedAt: now,
      nextSeq: 1,
      events: [],
    } satisfies TurnEventLog);
    await this.state.storage.delete("turnEvents"); // pre-#43 compatibility key; do not replay stale turns.
    await this.state.storage.setAlarm(now);
    await this.syncToD1();

    const { readable, writable } = new TransformStream<Uint8Array>();
    // Not awaited: the relay lives as long as the client reads. If the client
    // goes away the write fails and the relay stops; the alarm carries on.
    void this.relayTurnEvents(pending.turnId, writable.getWriter(), this.parseLastEventId(request));
    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Last-Event-ID": "0",
        ...corsHeaders(request, this.config.domain),
      },
    });
  }

  /** GET /live — reconnect to the current or most recent turn event log. */
  private async handleLive(request: Request): Promise<Response> {
    const latestTurnId = await this.state.storage.get<string>(LATEST_TURN_ID_KEY);
    const log = latestTurnId ? await this.loadTurnLog(latestTurnId) : await this.loadTurnLog();
    if (!log) {
      return json({ error: "No live turn is available." }, 404, request, this.config.domain);
    }

    const { readable, writable } = new TransformStream<Uint8Array>();
    void this.relayTurnEvents(log.turnId, writable.getWriter(), this.parseLastEventId(request));
    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Last-Event-ID": String(Math.max(0, log.nextSeq - 1)),
        ...corsHeaders(request, this.config.domain),
      },
    });
  }

  private parseLastEventId(request: Request): number {
    const raw = request.headers.get("Last-Event-ID");
    if (!raw) return 0;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  private async loadTurnLog(turnId?: string): Promise<TurnEventLog | undefined> {
    if (turnId) return this.state.storage.get<TurnEventLog>(turnEventsKey(turnId));
    const latestTurnId = await this.state.storage.get<string>(LATEST_TURN_ID_KEY);
    if (latestTurnId) return this.state.storage.get<TurnEventLog>(turnEventsKey(latestTurnId));
    return this.state.storage.get<TurnEventLog>("turnEvents");
  }

  private async putTurnLog(log: TurnEventLog): Promise<void> {
    await this.state.storage.put(turnEventsKey(log.turnId), log);
  }

  private async currentEventSeq(turnId?: string): Promise<number> {
    const log = await this.loadTurnLog(turnId);
    return log ? Math.max(0, log.nextSeq - 1) : 0;
  }

  private async jsonWithLastEventId(
    data: unknown,
    status: number,
    request: Request,
    turnId?: string,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Last-Event-ID": String(await this.currentEventSeq(turnId)),
        ...extraHeaders,
        ...corsHeaders(request, this.config.domain),
      },
    });
  }

  /** Stream a turn's persisted events to one SSE client until the turn ends. */
  private async relayTurnEvents(turnId: string, writer: WritableStreamDefaultWriter<Uint8Array>, afterSeq = 0): Promise<void> {
    const encoder = new TextEncoder();
    let seen = afterSeq;
    const deadline = Date.now() + RELAY_MAX_MS;
    // A cancelled stream rejects `closed` even when nothing is being written.
    let gone = false;
    writer.closed.catch(() => {
      gone = true;
    });
    try {
      for (;;) {
        if (gone) break;
        const pending = await this.state.storage.get<PendingTurn>("pendingTurn");
        const log = await this.loadTurnLog(turnId);
        if (log?.turnId === turnId) {
          for (const e of log.events) {
            if (e.seq <= seen) continue;
            const safe = publicEvent({ type: e.type, data: e.data }, turnId);
            if (safe) await writer.write(encoder.encode(`id: ${e.seq}\ndata: ${JSON.stringify(safe)}\n\n`));
            seen = e.seq;
          }
        }
        // Events are flushed before pendingTurn is deleted, so this read saw them all.
        if (!pending || pending.turnId !== turnId || Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, RELAY_POLL_MS));
      }
    } catch {
      /* client disconnected — the alarm loop is unaffected */
    } finally {
      writer.close().catch(() => {});
    }
  }

  /** Emits provider stream events plus session events (deploy_status). */
  private emitter(pending: PendingTurn): (event: TurnEvent) => Promise<void> {
    const scrub = scrubber(pending.aiConfig);
    return async (event) => {
      this.lastProgressAt = Date.now();
      const projected = publicEvent(event, pending.turnId);
      if (!projected) return;
      const safe = { ...projected, data: scrub(projected.data), timestamp: Date.now() };
      if (!this.eventBuffer || this.eventBuffer.turnId !== pending.turnId) {
        this.eventBuffer = { turnId: pending.turnId, events: [], lastFlush: Date.now() };
      }
      this.eventBuffer.events.push(safe);
      // A large write may stream arguments for many seconds without another
      // display event. Persist its filename now, before that generation ends.
      if (event.type === "tool_progress" || this.eventBuffer.events.length >= 20 || Date.now() - this.eventBuffer.lastFlush >= 250)
        await this.flushEvents();
    };
  }

  private async flushEvents(): Promise<void> {
    const buf = this.eventBuffer;
    if (!buf || buf.events.length === 0) return;
    const pending = buf.events.splice(0);
    buf.lastFlush = Date.now();
    const stored = await this.loadTurnLog(buf.turnId);
    const log: TurnEventLog = stored?.turnId === buf.turnId ? stored : { turnId: buf.turnId, nextSeq: 1, events: [] };
    for (const e of pending) {
      log.events.push({ seq: log.nextSeq++, type: e.type, data: e.data, ...(e.timestamp !== undefined ? { timestamp: e.timestamp } : {}) });
    }
    if (log.events.length > MAX_TURN_EVENTS) log.events = log.events.slice(-MAX_TURN_EVENTS);
    await this.state.storage.put(LATEST_TURN_ID_KEY, log.turnId);
    await this.putTurnLog(log);
  }

  /** Write the current LLM phase's messages into session.messages. */
  private commitPhaseMessages(session: SessionState, pending: PendingTurn): void {
    session.messages = [...session.messages.slice(0, pending.messagesCursor), ...pending.newMessages];
    pending.messagesCursor = Math.max(0, pending.messagesCursor - capMessages(session));
  }

  /** Stop tracking the oldest files past MAX_FILES, in the baseline too: a file
   *  missing only from the working set would be pushed as a deletion
   *  (computeFileDelta), while an untracked one is left alone in the repo. */
  private trimFiles(session: SessionState): void {
    const fileKeys = Object.keys(session.files);
    if (fileKeys.length > MAX_FILES) {
      const keep = new Set(fileKeys.slice(-MAX_FILES));
      for (const k of fileKeys) {
        if (keep.has(k)) continue;
        delete session.files[k];
        delete session.baselineFiles[k];
      }
    }
  }

  /** Durable Object alarm: run one step of the pending turn, persist, re-arm. */
  async alarm(): Promise<void> {
    const pending = await this.state.storage.get<PendingTurn>("pendingTurn");
    if (!pending) return;
    const session = await this.load();

    const budget = pending.phase.endsWith("infra") ? INFRA_STALL_THRESHOLD_MS : STALL_THRESHOLD_MS;
    if (Date.now() - pending.heartbeat > budget) {
      await this.failTurn(
        pending,
        `Build stalled — no progress for >${budget / 1000}s (${pending.phase}, step ${pending.loopIndex})`,
        "alarm",
        true,
      );
      return;
    }

    let next: number | "done";
    this.lastProgressAt = Date.now();
    try {
      next = await withIdleTimeout(
        this.runTurnStep(session, pending),
        budget,
        () => this.lastProgressAt,
        `Build stalled — no progress for >${budget / 1000}s (${pending.phase}, step ${pending.loopIndex})`,
      );
    } catch (err) {
      if (this.abandonedTurns.has(pending.turnId)) return;
      if (err instanceof StallError) {
        this.abandonedTurns.add(pending.turnId);
        await this.failTurn(pending, err.message, "alarm", true);
      } else if (pending.phase.startsWith("followup")) {
        await this.failTurn(pending, `The agent could not continue the original task: ${String(err)}`, "follow-up", true);
      } else {
        await this.failTurn(pending, String(err), "chat", false);
      }
      return;
    }

    if (this.abandonedTurns.has(pending.turnId)) return;
    if (next === "done") {
      await this.completeTurn(pending);
      return;
    }
    pending.heartbeat = Date.now();
    await this.flushEvents();
    await this.save();
    await this.state.storage.put("pendingTurn", pending);
    await this.state.storage.setAlarm(Date.now() + next);
  }

  /** One step. Returns the delay before the next alarm, or "done". */
  private async runTurnStep(session: SessionState, pending: PendingTurn): Promise<number | "done"> {
    if (pending.phase === "main-infra" || pending.phase === "followup-infra") return this.runInfraStep(session, pending);

    const emit = this.emitter(pending);
    if (pending.loopIndex >= MAX_LOOPS || (pending.totalSteps ?? pending.loopIndex) >= MAX_MODEL_STEPS) {
      const message = "The agent reached this turn's step limit before finishing. Your files are saved. Send a message to continue.";
      await emit({ type: "error", data: message });
      pending.newMessages.push({ role: "assistant", content: message });
      return this.finishLlmPhase(session, pending, `step-limit: ${message}`);
    }
    if (!pending.prepared) return this.finishLlmPhase(session, pending);
    pending.totalSteps = (pending.totalSteps ?? pending.loopIndex) + 1;

    const files = new Map(Object.entries(session.files));
    const counted = collectUsage(emit);
    const step = await runAgentStep(
      pending.aiConfig,
      pending.prepared,
      files,
      this.config,
      counted.emit,
      this.env,
      canPrepareFreshCapabilityPackages(session),
    );
    if (this.abandonedTurns.has(pending.turnId)) return "done";
    addUsage(session.tokenUsage, counted.usage);

    const scrub = scrubber(pending.aiConfig);
    switch (step.kind) {
      case "threw":
        // The error event is already out; keep it in the transcript and the error log too (#599).
        pending.newMessages.push({ role: "assistant", content: `Error: ${scrub(step.message)}` });
        return this.finishLlmPhase(session, pending, scrub(step.message));
      case "stream_error":
        pending.newMessages.push({ role: "assistant", content: scrub(step.message) });
        return this.finishLlmPhase(session, pending, scrub(step.message));
      case "rate_limited": {
        pending.retries++;
        if (pending.retries > MAX_RATE_LIMIT_RETRIES) {
          const message = "Rate limited after 3 retries. Wait a minute or switch to a BYOK provider (gear icon).";
          await emit({ type: "error", data: message });
          pending.newMessages.push({ role: "assistant", content: `Error: ${message}` });
          return this.finishLlmPhase(session, pending, message);
        }
        const retryDelay = 5000 * pending.retries;
        await emit({
          type: "text",
          data: `\n_Rate limited — retrying in ${retryDelay / 1000}s (attempt ${pending.retries}/${MAX_RATE_LIMIT_RETRIES})..._\n`,
        });
        return retryDelay; // same loopIndex
      }
    }

    pending.retries = 0;
    const appended = step.appended.map((message) =>
      message.toolCalls?.length || message.role === "tool_result" ? { ...message, turnId: pending.turnId } : message,
    );
    pending.prepared.messages.push(...appended);
    pending.newMessages.push(...appended);
    session.files = Object.fromEntries(files);
    delete session.previewDiagnostics;
    if (step.kind === "final") return this.finishFinalStep(session, pending, pending.prepared, step.appended.length === 0);
    this.commitPhaseMessages(session, pending);
    pending.anyToolCalls = true;
    if (step.kind === "infra") {
      pending.infraQueue = step.infraRequests.map((r) => r.toolCall);
      return this.finishLlmPhase(session, pending);
    }
    pending.loopIndex++;
    return stepDelayMs(pending.aiConfig);
  }

  /** A final reply can still leave the original deployment repair unresolved. */
  private async finishFinalStep(
    session: SessionState,
    pending: PendingTurn,
    prepared: PreparedTurn,
    empty: boolean,
  ): Promise<number | "done"> {
    const emit = this.emitter(pending);
    if (pending.repairPending) {
      if (!pending.repairNudged) {
        pending.repairNudged = true;
        appendStallNudge(prepared.messages, pending.newMessages, continuationPrompt(pending, false, true, session.deployStatus?.phase));
        this.commitPhaseMessages(session, pending);
        pending.loopIndex++;
        return stepDelayMs(pending.aiConfig);
      }
      this.commitPhaseMessages(session, pending);
      return this.stopIncompleteTurn(session, pending, REPAIR_UNRESOLVED);
    }
    const unfinished = unfinishedTask(pending.newMessages, pending.anyToolCalls);
    const stall = readOnlyStallAction(pending.newMessages, pending.anyToolCalls, session.appId, pending.nudged ?? false);
    if (stall === "nudge") {
      pending.nudged = true;
      appendStallNudge(prepared.messages, pending.newMessages, unfinished ? UNFINISHED_NUDGE : undefined);
      this.commitPhaseMessages(session, pending);
      pending.loopIndex++;
      return stepDelayMs(pending.aiConfig);
    }
    if (stall === "give_up") {
      const message = unfinished ? UNFINISHED_VISIBLE_ERROR : STALL_VISIBLE_ERROR;
      await emit({ type: "error", data: message });
      pending.newMessages.push({ role: "assistant", content: message });
      if (unfinished) return this.finishLlmPhase(session, pending, `incomplete-task: ${message}`);
    } else if (empty && pending.phase === "main") {
      // Nothing came back at all. A missing follow-up summary needs no notice.
      await emit({ type: "error", data: EMPTY_REPLY_ERROR });
      pending.newMessages.push({ role: "assistant", content: `Error: ${EMPTY_REPLY_ERROR}` });
      return this.finishLlmPhase(session, pending, EMPTY_REPLY_ERROR);
    }
    this.commitPhaseMessages(session, pending);
    return this.finishLlmPhase(session, pending);
  }

  /** End of an LLM phase: record terminal errors, commit, then infra or done. */
  private async finishLlmPhase(session: SessionState, pending: PendingTurn, streamError?: string): Promise<number | "done"> {
    const terminal =
      streamError ??
      emptyNoOutputError(
        pending.newMessages,
        pending.infraQueue.map((toolCall) => ({ toolCall })),
        pending.anyToolCalls,
      );
    if (terminal)
      this.logError(
        terminal.startsWith("empty-no-output")
          ? "agent-empty"
          : terminal.startsWith("incomplete-task") || terminal.startsWith("step-limit")
            ? "agent-incomplete"
            : "agent-stream",
        terminal,
      );
    this.commitPhaseMessages(session, pending);
    if (session.errors.length > MAX_ERRORS) session.errors = session.errors.slice(-MAX_ERRORS);
    this.trimFiles(session);
    if (pending.phase === "main") pending.turnSaved = true;
    await this.save();
    await this.syncToD1();

    if (pending.infraQueue.length === 0) return "done";
    if (!this.deployEnv()) {
      await this.emitter(pending)({ type: "error", data: "Server configuration error: deploy environment not available." });
      return "done";
    }
    pending.phase = pending.phase === "main" ? "main-infra" : "followup-infra";
    pending.infraResults = [];
    return 0;
  }

  private deployEnv(): DeployEnv | null {
    return this.env.GITHUB_TOKEN ? { GITHUB_TOKEN: this.env.GITHUB_TOKEN, PLATFORM: this.env.PLATFORM, DB: this.env.DB } : null;
  }

  /** Execute the next queued infra tool (one per alarm). */
  private async runInfraStep(session: SessionState, pending: PendingTurn): Promise<number | "done"> {
    const emit = this.emitter(pending);
    const tc = pending.infraQueue[pending.infraResults.length];
    const deployEnv = this.deployEnv();
    if (tc && deployEnv) {
      const running = readActivity(tc, "running");
      if (running) await emit({ type: "tool_progress", data: JSON.stringify(activityPayload(running)) });
      const files = new Map(Object.entries(session.files));
      const baselineFiles = new Map(Object.entries(session.baselineFiles));
      let toolResult: string;
      let reportedPhase: string | undefined;
      try {
        toolResult = await executeInfraTool(tc, {
          appId: session.appId,
          ownerId: session.ownerId,
          ownerLogin: session.ownerLogin,
          authHeader: pending.authHeader,
          files,
          baselineFiles,
          env: deployEnv,
          config: this.config,
          isAdmin: session.ownerIsAdmin ?? false,
          deployStatus: session.deployStatus,
          onDeployStatus: async (status) => {
            if (this.abandonedTurns.has(pending.turnId)) return;
            reportedPhase = status.phase;
            session.deployStatus = status;
            this.logDeploy(status.phase, deployStatusDetail(status));
            if (status.phase === "error") this.logError("deploy", status.error);
            await this.state.storage.put("session", session);
            await emit({ type: "deploy_status", data: JSON.stringify(status) });
            if (status.phase === "live" || status.phase === "error") {
              await this.sendPush(status.phase === "live" ? "Your build is live!" : "Build failed");
              await this.syncToD1();
            }
          },
          onAppDeployed: async (id, name) => {
            if (this.abandonedTurns.has(pending.turnId)) return;
            session.appId = id;
            session.appName = name;
            session.deployStatus = { phase: "provisioning", steps: [] };
            this.logDeploy("provisioning", `Starting deploy for ${name} (${id})`);
            await this.state.storage.put("session", session);
          },
        });
      } catch (err) {
        toolResult = `Tool ${tc.name} threw an error: ${String(err)}`;
      }
      if (this.abandonedTurns.has(pending.turnId)) return "done";
      session.files = Object.fromEntries(files);
      delete session.previewDiagnostics;
      session.baselineFiles = Object.fromEntries(baselineFiles);
      const result = { id: tc.id, content: boundedToolOutput(toolResult), isError: failedToolResult(tc.name, { content: toolResult }) };
      trackRepair(pending, tc, result, reportedPhase);
      await emit({ type: "tool_result", data: JSON.stringify(toolResultEvent(tc, result)) });
      pending.infraResults.push(result);
      if (pending.infraResults.length < pending.infraQueue.length) return 0;
    }

    // All infra tools done: one tool_result message matching the assistant's calls.
    session.messages.push({ role: "tool_result", content: "", toolResults: pending.infraResults, turnId: pending.turnId });
    capMessages(session);
    const hasError = pending.infraResults.some((r) => r.isError === true);
    const followups = pending.followups ?? 0;
    if ((pending.failedDeployments ?? 0) >= MAX_FAILED_DEPLOYMENTS) return this.stopIncompleteTurn(session, pending, REPAIR_ATTEMPT_LIMIT);
    if (followups >= MAX_INFRA_FOLLOWUPS || (pending.totalSteps ?? 0) >= MAX_MODEL_STEPS)
      return this.stopIncompleteTurn(session, pending, actionLimitNotice(pending.repairPending));
    await this.save();
    await this.syncToD1();

    // Reads advance the original task, not a synthetic "summarise" task.
    pending.followups = followups + 1;
    const diagnosticOnly = pending.infraQueue.every((call) => call.name !== "deploy" && call.name !== "push_update");
    const followUpPrompt = continuationPrompt(pending, hasError, diagnosticOnly, session.deployStatus?.phase);
    pending.phase = "followup";
    pending.loopIndex = 0;
    pending.retries = 0;
    pending.anyToolCalls = false;
    pending.infraQueue = [];
    pending.infraResults = [];
    pending.messagesCursor = session.messages.length;
    pending.prepared = prepareTurn(pending.aiConfig, session.messages, followUpPrompt, this.config, this.sessionContext(session));
    pending.newMessages = [{ role: "user", content: followUpPrompt, internal: true }];
    return 0;
  }

  private async stopIncompleteTurn(session: SessionState, pending: PendingTurn, message: string): Promise<"done"> {
    this.logError("agent-incomplete", `incomplete-task: ${message}`);
    await this.emitter(pending)({ type: "error", data: message });
    session.messages.push({ role: "assistant", content: message });
    capMessages(session);
    await this.save();
    await this.syncToD1();
    return "done";
  }

  private async completeTurn(pending: PendingTurn): Promise<void> {
    await this.emitter(pending)({ type: "done", data: "" });
    await this.flushEvents();
    await this.clearPendingTurn(pending.turnId);
    await this.save();
    await this.syncToD1();
  }

  /** End a turn with an error that is durable in session.errors and D1. */
  private async failTurn(pending: PendingTurn, message: string, source: string, stalled: boolean): Promise<void> {
    const safe = scrubber(pending.aiConfig)(message);
    const session = await this.load();
    this.logError(source, safe);
    await this.emitter(pending)({ type: "error", data: safe });
    // A turn that failed before its first save gets the error
    // appended to the saved user message. A stall always gets one, so the chat
    // shows why the build stopped instead of just going quiet.
    if (stalled || !pending.turnSaved) {
      if (pending.phase === "main" && !pending.turnSaved) this.commitPhaseMessages(session, pending);
      session.messages.push({ role: "assistant", content: `Error: ${safe}` });
      capMessages(session);
    }
    await this.flushEvents();
    await this.clearPendingTurn(pending.turnId);
    await this.save();
    await this.syncToD1();
  }

  private async clearPendingTurn(turnId: string): Promise<void> {
    const current = await this.state.storage.get<PendingTurn>("pendingTurn");
    if (current?.turnId === turnId) {
      const log = await this.loadTurnLog(turnId);
      if (log) await this.putTurnLog({ ...log, startedAt: log.startedAt ?? current.startedAt, completedAt: Date.now() });
      await this.state.storage.delete("pendingTurn");
    }
  }

  /** GET /status — current session state */
  private async handleStatus(request: Request): Promise<Response> {
    const session = await this.load();
    const pending = await this.state.storage.get<PendingTurn>("pendingTurn");
    const turnActive = !!pending;
    const diagnostics = await this.diagnosticSnapshot(session, pending);
    return json(
      {
        diagnostics,
        messageCount: session.messages.length,
        fileCount: Object.keys(session.files).length,
        tokenUsage: session.tokenUsage,
        deployStatus: session.deployStatus,
        appId: session.appId,
        archetype: session.archetype ?? "generic",
        appUrl: session.deployStatus?.phase === "live" ? session.deployStatus.appUrl : null,
        devStatus: this.computeDevStatus(session, turnActive),
      },
      200,
      request,
      this.config.domain,
    );
  }

  private async diagnosticSnapshot(session: SessionState, pending: PendingTurn | undefined) {
    const revision = await workspaceRevision(previewFiles(session.files));
    const log = await this.loadTurnLog();
    const budget = pending?.phase.endsWith("infra") ? INFRA_STALL_THRESHOLD_MS : STALL_THRESHOLD_MS;
    return sessionDiagnostics(session, pending, log, revision, Date.now(), budget);
  }

  /** Read stored state only. Do not call activePendingTurn(): that method may
   * fail and clear an old turn while a diagnostic read must preserve evidence. */
  private async handleDiagnostics(request: Request): Promise<Response> {
    const session = await this.load();
    const pending = await this.state.storage.get<PendingTurn>("pendingTurn");
    const response = json(await this.diagnosticSnapshot(session, pending), 200, request, this.config.domain);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  /**
   * Coarse "what is the agent doing right now" for the My Apps list.
   *   working   — a chat turn is actively streaming in this DO (pulsing)
   *   deploying — provisioning/building/pushing
   *   error     — last deploy failed (red)
   *   idle      — finished / never started / disconnected (blank)
   * `working` reflects an active turn (in memory, or a persisted alarm-loop
   * turn), which stays true while the turn runs server-side even after the
   * client disconnects — so the list shows the agent is still building after
   * you've switched apps.
   */
  private computeDevStatus(session: SessionState, turnActive: boolean): { state: string; detail: string } {
    const phase = session.deployStatus?.phase;
    const deploying = !!phase && !["live", "error"].includes(phase);
    if (turnActive) return { state: "working", detail: "Building…" };
    if (deploying) return { state: "deploying", detail: `Deploying — ${phase}` };
    if (phase === "error") {
      return { state: "error", detail: (session.deployStatus?.error || "Build failed").slice(0, 80) };
    }
    if (phase === "live") return { state: "idle", detail: "Live" };
    return { state: "idle", detail: session.messages.length > 1 ? "Idle" : "Empty" };
  }

  /** GET /files — list files with sizes */
  private async handleListFiles(request: Request): Promise<Response> {
    const session = await this.load();
    const files = Object.entries(session.files).map(([path, content]) => ({
      path,
      size: content.length,
    }));
    return json({ files }, 200, request, this.config.domain);
  }

  /** Source is owner-authenticated; only the parent builder fetches it, never the preview origin. */
  private async handleWorkspace(request: Request): Promise<Response> {
    const active = !!(await this.activePendingTurn());
    const session = await this.load();
    const files = previewFiles(session.files);
    const revision = await workspaceRevision(files);
    const response = json({ files, revision, active, appId: session.appId, appName: session.appName }, 200, request, this.config.domain);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  private async handleWorkspaceErrors(request: Request): Promise<Response> {
    const reply = (body: unknown, status = 200) => {
      const response = json(body, status, request, this.config.domain);
      response.headers.set("Cache-Control", "no-store");
      return response;
    };
    // Stream with a cap rather than buffering an arbitrary client body.
    const reader = request.body?.getReader();
    if (!reader) return reply({ error: "Preview diagnostics required." }, 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16_384) {
        await reader.cancel();
        return reply({ error: "Preview diagnostics are too large." }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return reply({ error: "Invalid preview diagnostics." }, 400);
    }
    const diagnostics = parsePreviewDiagnostics(body);
    if (!diagnostics) return reply({ error: "Invalid preview diagnostics." }, 400);
    const session = await this.load();
    const source = session.files;
    if (diagnostics.revision !== (await workspaceRevision(previewFiles(source))) || session.files !== source) {
      return reply({ error: "The preview has changed; refresh before reporting errors." }, 409);
    }
    session.previewDiagnostics = diagnostics;
    await this.save();
    return reply({ ok: true });
  }

  private logError(source: string, message: string) {
    if (!this.session) return;
    this.session.errors.push({ timestamp: new Date().toISOString(), source, message: message.slice(0, 500) });
    // Keep last 50 errors
    if (this.session.errors.length > 50) this.session.errors = this.session.errors.slice(-50);
  }

  /** Append a deploy event to the persistent log. */
  private logDeploy(phase: string, detail: string) {
    if (!this.session) return;
    this.session.deployLog.push({ timestamp: new Date().toISOString(), phase, detail: detail.slice(0, 500) });
    // Cap at 200 entries (a single deploy is ~5-10 events; keeps history across deploys)
    if (this.session.deployLog.length > 200) this.session.deployLog = this.session.deployLog.slice(-200);
  }

  /** Write transcript + deploy_log + errors to D1 for durable admin/debug persistence beyond DO eviction. */
  private async syncToD1(): Promise<void> {
    if (!this.session?.sessionId) return;
    try {
      await this.env.DB.prepare(
        `UPDATE agent_sessions SET messages = ?, deploy_log = ?, errors = ?, deploy_state = ?, updated_at = ? WHERE session_id = ?`,
      )
        .bind(
          JSON.stringify(publicHistory(this.session.messages)),
          JSON.stringify(this.session.deployLog),
          JSON.stringify(this.session.errors),
          this.session.deployStatus ? JSON.stringify(this.session.deployStatus) : null,
          Date.now(),
          this.session.sessionId,
        )
        .run();
    } catch {
      // D1 sync is best-effort — DO storage is still authoritative while alive
    }
    await this.syncUsageToD1();
  }

  /**
   * Usage columns (#16), written separately from the transcript so a failure
   * here, e.g. the agent deploying before the backend's migration ran, never
   * costs the messages/errors sync above, and never reaches chat.
   */
  private async syncUsageToD1(): Promise<void> {
    const session = this.session;
    if (!session?.sessionId) return;
    try {
      await this.env.DB.prepare(
        `UPDATE agent_sessions SET input_tokens = ?, output_tokens = ?, ai_provider = ?, ai_model = ?, ai_source = ? WHERE session_id = ?`,
      )
        .bind(
          Math.max(0, Math.round(session.tokenUsage?.input ?? 0)),
          Math.max(0, Math.round(session.tokenUsage?.output ?? 0)),
          session.aiProvider ?? null,
          session.aiModel ?? null,
          session.aiSource ?? null,
          session.sessionId,
        )
        .run();
    } catch {
      /* best-effort */
    }
  }

  /** Remember what this turn uses and who pays for it (#16), before any
   *  validation, so a "No API key found" turn still shows what was tried. */
  private async recordAiSource(body: Partial<ChatBody>): Promise<void> {
    const session = await this.load();
    session.aiProvider = body.aiConfig?.provider ?? null;
    session.aiModel = body.aiConfig?.model ?? null;
    session.aiSource = body.aiSource && AI_SOURCES.includes(body.aiSource) ? body.aiSource : "none";
  }

  /** GET /errors — return server-side errors for debugging */
  private async handleErrors(request: Request): Promise<Response> {
    const session = await this.load();
    return json({ errors: session.errors }, 200, request, this.config.domain);
  }

  /** GET /history — return all conversation messages for restoring UI */
  private async handleHistory(request: Request): Promise<Response> {
    const session = await this.load();
    const history = publicHistory(session.messages);
    return json(
      {
        messages: history,
        appId: session.appId,
        appName: session.appName,
        deployStatus: session.deployStatus,
        deployLog: session.deployLog,
        errors: session.errors,
        tokenUsage: session.tokenUsage,
        archetype: session.archetype ?? "generic",
        fileCount: Object.keys(session.files).length,
      },
      200,
      request,
      this.config.domain,
    );
  }

  /** Apply or preview canonical first-party capabilities in the builder's virtual app. */
  private async handleCapabilities(request: Request): Promise<Response> {
    const reply = (body: unknown, status = 200) => json(body, status, request, this.config.domain);
    const body = await request.json<{ capabilities?: string[]; dryRun?: boolean; update?: boolean }>().catch(() => null);
    if (
      !Array.isArray(body?.capabilities) ||
      body.capabilities.length === 0 ||
      body.capabilities.length > 32 ||
      body.capabilities.some((id) => typeof id !== "string")
    )
      return reply({ error: "capabilities must be a non-empty array of capability IDs" }, 400);
    if (body.dryRun !== true && (await this.activePendingTurn()))
      return reply({ error: "Cannot apply capabilities while a build is in progress." }, 409);
    const session = await this.load();
    try {
      const result = await applyCapabilitiesToTemplate(
        session.files,
        body.capabilities,
        body.dryRun === true,
        body.update === true,
        canPrepareFreshCapabilityPackages(session),
      );
      if (body.dryRun !== true) {
        session.files = result.files;
        delete session.previewDiagnostics;
        await this.save();
      }
      return reply({ dryRun: body.dryRun === true, changes: result.changes, prerequisites: result.prerequisites });
    } catch (error) {
      return reply({ error: error instanceof Error ? error.message : "Capability planning failed" }, 400);
    }
  }

  /** POST /import — open an existing app in this session (#12). Body: { appId }.
   *  Only the app's owner (by apps.owner_login) or a platform admin may, and a
   *  session bound to another app can't be re-pointed. The repo's files become
   *  both the session's files and its baseline, so a later push_update sends
   *  only real edits instead of overwriting the app with a scaffold. */
  private async handleImport(request: Request): Promise<Response> {
    const reply = (body: unknown, status: number) => json(body, status, request, this.config.domain);
    const body = await request.json<{ appId?: string }>().catch(() => null);
    const appId = body?.appId;
    if (!appId || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(appId)) return reply({ error: "valid appId required" }, 400);

    const session = await this.load();
    if (session.appId && session.appId !== appId) return reply({ error: "session already linked to a different app" }, 409);
    // A running turn holds its own copy of the files and would write it back
    // over the import (#592).
    if (await this.activePendingTurn()) return reply({ error: "Cannot import while a build is in progress." }, 409);

    const isAdmin = session.ownerIsAdmin ?? false;
    if (!this.env.DB && !isAdmin) return reply({ error: "cannot verify app ownership right now" }, 503);
    const owner = this.env.DB ? await readAppOwner(this.env.DB, appId, this.config.store) : null;
    const access = editAccess(owner, { id: session.ownerId, login: session.ownerLogin }, isAdmin);
    if (access === "unknown_app") return reply({ error: `no ${this.config.noun} "${appId}"` }, 404);
    if (access === "not_owner") return reply({ error: `you do not own "${appId}"` }, 403);

    const imported = await fetchRepoFiles(`${this.config.org}/${appId}`, this.config.agentName, this.env.GITHUB_TOKEN);
    if (!imported.ok) return reply({ error: imported.error }, imported.status);

    const appUrl = `https://${appId}.${this.config.domain}`;
    session.files = imported.files;
    delete session.previewDiagnostics;
    session.baselineFiles = { ...imported.files };
    session.freshTemplate = false;
    session.appId = appId;
    session.appName = owner?.display_name || appId;
    session.deployStatus = { phase: "live", appUrl };
    this.logDeploy("live", `Imported ${Object.keys(imported.files).length} files from ${this.config.org}/${appId}`);
    await this.save();

    return reply({ ok: true, appId, appUrl, appName: session.appName, fileCount: Object.keys(imported.files).length }, 200);
  }

  /** POST /reset — start over */
  private async handleReset(request: Request): Promise<Response> {
    const running = await this.state.storage.get<PendingTurn>("pendingTurn");
    if (running) this.abandonedTurns.add(running.turnId);
    const latestTurnId = await this.state.storage.get<string>(LATEST_TURN_ID_KEY);
    await this.state.storage.delete([
      "pendingTurn",
      "turnEvents",
      LATEST_TURN_ID_KEY,
      ...(latestTurnId ? [turnEventsKey(latestTurnId)] : []),
    ]);
    await this.state.storage.deleteAlarm();
    this.session = this.freshSession({
      ownerId: this.session?.ownerId ?? null,
      tokenHash: this.session?.tokenHash ?? null,
      tokenValidatedAt: this.session?.tokenValidatedAt ?? null,
      archetype: this.session?.archetype,
    });
    await this.save();
    return json({ ok: true }, 200, request, this.config.domain);
  }

  /** POST /push-subscribe — store push subscription for notifications */
  private async handlePushSubscribe(request: Request): Promise<Response> {
    const sub = await request.json<PushSubscription>();
    if (!sub.endpoint) {
      return json({ error: "endpoint required" }, 400, request, this.config.domain);
    }
    // Validate push endpoint is a known push service (prevents SSRF via push notifications)
    try {
      const host = new URL(sub.endpoint).hostname;
      const allowed =
        host.endsWith(".push.services.mozilla.com") ||
        host.endsWith(".google.com") ||
        host.endsWith(".googleapis.com") ||
        host.endsWith(".windows.com") ||
        host.endsWith(".push.apple.com") ||
        host.endsWith(".web.push.apple.com") ||
        host.endsWith(".notify.windows.com");
      if (!allowed) {
        return json({ error: "Invalid push endpoint domain" }, 400, request, this.config.domain);
      }
    } catch {
      return json({ error: "Invalid push endpoint URL" }, 400, request, this.config.domain);
    }
    await this.state.storage.put("pushSubscription", sub);
    return json({ ok: true }, 200, request, this.config.domain);
  }

  /** Send a push notification to the subscribed client */
  private async sendPush(_message: string): Promise<void> {
    if (!this.env.VAPID_PUBLIC_KEY || !this.env.VAPID_PRIVATE_KEY) return;
    const sub = await this.state.storage.get<PushSubscription>("pushSubscription");
    if (!sub) return;
    try {
      await sendWebPush(sub, this.env.VAPID_PUBLIC_KEY, this.env.VAPID_PRIVATE_KEY);
    } catch {
      // Push failed (subscription expired, etc.) — don't crash the session
    }
  }
}

async function hashToken(token: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
