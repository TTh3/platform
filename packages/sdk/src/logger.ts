import type { Auth } from './auth.js';
import { authedFetch } from './authed-fetch.js';
import {
  copyLogEntry,
  discardLegacyLogs,
  LOG_PARTITION_LIMIT,
  type LogQueue,
  loadLogQueue,
  logStorageKey,
  newLogQueue,
  removeLogQueue,
  saveLogQueue,
  trimLogQueue,
} from './logger-store.js';

/**
 * Platform logger -- captures errors, SDK API calls, and custom events.
 *
 * Three storage layers:
 * 1. In-memory ring buffer (last 200 entries, always available)
 * 2. localStorage (last 500 entries, survives page refresh)
 * 3. Server-side (batched upload to /v1/apps/:appId/logs, survives everything)
 *
 * Automatic captures:
 * - Uncaught errors (window.onerror)
 * - Unhandled promise rejections
 * - SDK API call results (proxy, kv, collections, etc.)
 * - Network failures
 *
 * Manual: fas.log.info/warn/error/debug(message, data?)
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: number;
  level: LogLevel;
  category: string;
  message: string;
  data?: unknown;
  /** Build metadata, attached to first entry of each session */
  build?: BuildMeta;
}

export interface BuildMeta {
  appVersion?: string | undefined;
  commitSha?: string | undefined;
  buildDate?: string | undefined;
  sdkVersion: string;
  userAgent: string;
  url: string;
  viewport: string;
  theme?: string | undefined;
}

// Must track package.json version — bumped on release. Guarded by version.test.ts
// so a forgotten bump fails CI instead of silently misattributing telemetry.
export const SDK_VERSION = '0.22.12';
const UPLOAD_BATCH_SIZE = 50;
const UPLOAD_INTERVAL_MS = 30_000;

export class Logger {
  private readonly queues = new Map<string, LogQueue>();
  private uploadTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private destroyed = false;
  private readonly onError = (e: ErrorEvent) =>
    this.add('error', 'uncaught', e.message, {
      filename: e.filename?.split('/').slice(-2).join('/'),
      line: e.lineno,
      col: e.colno,
    });
  private readonly onRejection = (e: PromiseRejectionEvent) =>
    this.add('error', 'promise', e.reason instanceof Error ? e.reason.message : String(e.reason));

  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
  ) {
    discardLegacyLogs(appId);
    this.activeQueue();
    this.unsubscribe = auth.onChange(() => {
      if (!this.destroyed) this.activeQueue();
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('error', this.onError);
      window.addEventListener('unhandledrejection', this.onRejection);
      this.uploadTimer = setInterval(() => {
        void this.flush();
      }, UPLOAD_INTERVAL_MS);
    }
  }

  private principal(): string {
    return this.auth.user?.id ? `user:${this.auth.user.id}` : 'guest';
  }

  private activeQueue(): LogQueue {
    const principal = this.principal();
    let queue = this.queues.get(principal);
    if (!queue) {
      queue = loadLogQueue(this.appId, principal);
      this.queues.set(principal, queue);
    }
    // Map insertion order is this instance's bounded LRU; stored partitions have
    // a separate bounded LRU so another tab never overwrites a different account.
    this.queues.delete(principal);
    this.queues.set(principal, queue);
    while (this.queues.size > LOG_PARTITION_LIMIT) {
      const oldest = this.queues.keys().next().value;
      if (oldest === undefined) break;
      this.queues.delete(oldest);
    }
    return queue;
  }

  private save(queue: LogQueue): void {
    if (this.destroyed || this.queues.get(queue.principal) !== queue) return;
    for (const key of saveLogQueue(this.appId, queue, this.principal())) {
      for (const [principal, existing] of this.queues) {
        if (existing !== queue && logStorageKey(this.appId, principal) === key)
          this.queues.delete(principal);
      }
    }
  }

  // ── Public API ────────────────────────────────────────────────

  debug(message: string, data?: unknown) {
    this.add('debug', 'app', message, data);
  }
  info(message: string, data?: unknown) {
    this.add('info', 'app', message, data);
  }
  warn(message: string, data?: unknown) {
    this.add('warn', 'app', message, data);
  }
  error(message: string, data?: unknown) {
    this.add('error', 'app', message, data);
  }

  /** Active account/guest entries only (newest first). */
  entries(): LogEntry[] {
    if (this.destroyed) return [];
    return this.activeQueue()
      .buffer.map((entry) => copyLogEntry(entry)!)
      .filter(Boolean)
      .reverse();
  }

  /** Dump all logs as a formatted string (for console or clipboard). */
  dump(): string {
    return this.entries()
      .map((e) => {
        const time = new Date(e.ts).toISOString().slice(11, 23);
        const data = e.data ? ` ${JSON.stringify(e.data)}` : '';
        return `${time} [${e.level.toUpperCase().padEnd(5)}] ${e.category}: ${e.message}${data}`;
      })
      .join('\n');
  }

  /** Clear this account/guest partition only, invalidating any old upload. */
  clear() {
    if (this.destroyed) return;
    const principal = this.principal();
    this.queues.set(principal, newLogQueue(principal));
    removeLogQueue(this.appId, principal);
  }

  /** Upload only the active signed-in account's pending queue. */
  async flush(): Promise<void> {
    if (this.destroyed) return;
    const queue = this.activeQueue();
    if (queue.principal === 'guest' || !this.auth.token) return;
    if (queue.uploading) return queue.uploading;
    const pending = this.doUploadBatch(queue).finally(() => {
      if (queue.uploading === pending) queue.uploading = null;
    });
    queue.uploading = pending;
    return pending;
  }

  /** Get build metadata for the current session. */
  getBuildMeta(): BuildMeta {
    const env: Record<string, string | undefined> =
      typeof import.meta !== 'undefined'
        ? ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {})
        : {};
    return {
      appVersion: env.VITE_APP_VERSION ?? undefined,
      commitSha: env.VITE_COMMIT_SHA ?? undefined,
      buildDate: env.VITE_BUILD_DATE ?? undefined,
      sdkVersion: SDK_VERSION,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      url: typeof location !== 'undefined' ? location.href : 'unknown',
      viewport:
        typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown',
      theme: typeof document !== 'undefined' ? document.documentElement.dataset.theme : undefined,
    };
  }

  // ── Internal: used by SDK modules to log API calls ────────────

  /** @internal Log an SDK API call result. */
  _api(method: string, path: string, status: number, durationMs: number, error?: string) {
    this.add(
      error ? 'error' : 'info',
      'sdk',
      `${method} ${path} ${status} (${durationMs}ms)`,
      error ? { error } : undefined,
    );
  }

  /** @internal Log a render error caught by Shell's error boundary. */
  _renderError(
    message: string,
    data: {
      stack?: string | undefined;
      componentStack?: string | undefined;
      path?: string | undefined;
    },
  ) {
    this.add('error', 'react.error-boundary', message, data);
  }

  // ── Private ───────────────────────────────────────────────────

  private add(level: LogLevel, category: string, message: string, data?: unknown) {
    if (this.destroyed) return;
    const queue = this.activeQueue();
    const entry = copyLogEntry({
      ts: Date.now(),
      level,
      category,
      message,
      data,
      ...(!queue.sessionLogged ? { build: this.getBuildMeta() } : {}),
    });
    if (!entry) {
      queue.dropped++;
      this.save(queue);
      return;
    }
    queue.sessionLogged = true;
    queue.buffer.push(entry);
    trimLogQueue(queue);
    this.save(queue);
  }

  private async doUploadBatch(queue: LogQueue): Promise<void> {
    const token = this.auth.token;
    if (!token || this.principal() !== queue.principal || Date.now() < queue.pausedUntil) return;
    const evicted = queue.evicted;
    const startIdx = Math.max(0, queue.uploadedThrough - evicted);
    const batch = queue.buffer.slice(startIdx, startIdx + UPLOAD_BATCH_SIZE);
    if (!batch.length) return;
    try {
      const res = await authedFetch(
        {
          token,
          handleUnauthorized: (requestToken) => {
            if (!this.destroyed && this.queues.get(queue.principal) === queue)
              this.auth.handleUnauthorized(requestToken);
          },
        },
        `${this.apiBase}/v1/apps/${encodeURIComponent(this.appId)}/logs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries: batch }),
        },
      );
      // The account can change during fetch. Only the original, still retained
      // queue may receive this result; clear/eviction/destroy invalidate it.
      if (this.destroyed || this.queues.get(queue.principal) !== queue) return;
      if (res.status === 429) {
        const midnight = new Date();
        midnight.setUTCHours(24, 0, 0, 0);
        queue.pausedUntil = midnight.getTime();
        this.save(queue);
        return;
      }
      if (res.status >= 500 || res.status === 408) return;
      queue.uploadedThrough = evicted + startIdx + batch.length;
      this.save(queue);
    } catch {
      // Keep the originating queue pending after transient failure/401. It can
      // retry only when that same principal is signed in again.
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.uploadTimer) clearInterval(this.uploadTimer);
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('error', this.onError);
      window.removeEventListener('unhandledrejection', this.onRejection);
    }
    this.queues.clear();
  }
}
