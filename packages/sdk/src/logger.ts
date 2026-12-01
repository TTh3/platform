import type { Auth } from './auth.js';
import { authedFetch } from './authed-fetch.js';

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
export const SDK_VERSION = '0.21.31';
const MEMORY_LIMIT = 200;
const STORAGE_LIMIT = 500;
const STORAGE_KEY_PREFIX = 'fas_logs:';
const UPLOAD_BATCH_SIZE = 50;
const UPLOAD_INTERVAL_MS = 30_000; // 30s

export class Logger {
  private buffer: LogEntry[] = [];
  private uploadTimer: ReturnType<typeof setInterval> | null = null;
  private sessionLogged = false;
  // Upload watermark over the logical entry stream. `evicted` counts entries
  // dropped off the front of the ring buffer; `uploadedThrough` counts stream
  // entries confirmed uploaded. Together they let uploadBatch() send each entry
  // exactly once without disturbing the recent()/entries() view held in `buffer`.
  private uploadedThrough = 0;
  private evicted = 0;
  // After a 429 (the per-user daily row cap) uploads pause until the cap
  // resets at the next UTC midnight.
  private pausedUntil = 0;

  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
  ) {
    if (typeof window !== 'undefined') {
      this.installGlobalHandlers();
      this.loadFromStorage();
      this.startUploadTimer();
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

  /** Get all in-memory log entries (newest first). */
  entries(): LogEntry[] {
    return [...this.buffer].reverse();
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

  /** Clear all logs (memory + localStorage). */
  clear() {
    this.buffer = [];
    this.uploadedThrough = 0;
    this.evicted = 0;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(`${STORAGE_KEY_PREFIX}${this.appId}`);
      }
    } catch {
      // Storage may be blocked; memory has still been cleared.
    }
  }

  /** Force upload pending logs to server now. */
  async flush(): Promise<void> {
    await this.uploadBatch();
  }

  /** Get build metadata for the current session. */
  getBuildMeta(): BuildMeta {
    const env = typeof import.meta !== 'undefined' ? ((import.meta as any).env ?? {}) : {};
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
    const entry: LogEntry = { ts: Date.now(), level, category, message, data };

    // Attach build meta to first entry
    if (!this.sessionLogged) {
      entry.build = this.getBuildMeta();
      this.sessionLogged = true;
    }

    this.buffer.push(entry);
    if (this.buffer.length > MEMORY_LIMIT) {
      const drop = this.buffer.length - MEMORY_LIMIT;
      this.buffer = this.buffer.slice(drop);
      this.evicted += drop;
    }

    this.saveToStorage();
  }

  private installGlobalHandlers() {
    window.addEventListener('error', (e) => {
      this.add('error', 'uncaught', e.message, {
        filename: e.filename?.split('/').slice(-2).join('/'),
        line: e.lineno,
        col: e.colno,
      });
    });

    window.addEventListener('unhandledrejection', (e) => {
      const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
      this.add('error', 'promise', reason);
    });
  }

  // Stored as { entries, uploaded }: how many of `entries` (from the front)
  // were already uploaded, so a reload doesn't send them again (#280) while
  // entries a crash left behind still go out once.
  private saveToStorage() {
    try {
      if (typeof localStorage === 'undefined') return;
      const entries = this.buffer.slice(-STORAGE_LIMIT);
      const skipped = this.buffer.length - entries.length;
      const uploadedInBuffer = this.uploadedThrough - this.evicted - skipped;
      const uploaded = Math.min(Math.max(uploadedInBuffer, 0), entries.length);
      localStorage.setItem(
        `${STORAGE_KEY_PREFIX}${this.appId}`,
        JSON.stringify({ entries, uploaded }),
      );
    } catch {
      // Storage full or unavailable, ignore
    }
  }

  private loadFromStorage() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(`${STORAGE_KEY_PREFIX}${this.appId}`);
      if (!raw) return;
      const saved = JSON.parse(raw) as LogEntry[] | { entries?: unknown; uploaded?: unknown };
      // A bare array is the pre-#280 format, which didn't record uploads:
      // treat it as not uploaded rather than risk dropping crash logs.
      const entries = Array.isArray(saved) ? saved : saved?.entries;
      if (!Array.isArray(entries)) return;
      const uploaded =
        !Array.isArray(saved) && typeof saved.uploaded === 'number' ? saved.uploaded : 0;
      this.buffer = (entries as LogEntry[]).slice(-MEMORY_LIMIT);
      const dropped = entries.length - this.buffer.length;
      this.evicted = 0;
      this.uploadedThrough = Math.min(Math.max(uploaded - dropped, 0), this.buffer.length);
    } catch {
      // Storage blocked or corrupted, ignore
    }
  }

  private startUploadTimer() {
    this.uploadTimer = setInterval(() => {
      this.uploadBatch().catch(() => {});
    }, UPLOAD_INTERVAL_MS);
  }

  private async uploadBatch(): Promise<void> {
    // Serialize uploads: a manual flush() firing at the same instant as the
    // interval tick would otherwise read the same watermark, slice the same
    // batch, and POST it twice — the exact duplication the watermark prevents
    // for serial uploads. Coalesce concurrent callers onto one in-flight upload.
    if (this.uploading) return this.uploading;
    this.uploading = this.doUploadBatch().finally(() => {
      this.uploading = null;
    });
    return this.uploading;
  }

  private uploading: Promise<void> | null = null;

  private async doUploadBatch(): Promise<void> {
    if (!this.auth.token || Date.now() < this.pausedUntil) return;

    // Send the oldest not-yet-uploaded entries (a watermark over the stream),
    // so each entry uploads exactly once instead of re-sending the tail every
    // tick (which previously created duplicate rows server-side every 30s).
    // Snapshot `evicted`: entries logged during the await can evict more of the
    // buffer, and the watermark must count from where this batch was sliced.
    const evicted = this.evicted;
    const startIdx = Math.max(0, this.uploadedThrough - evicted);
    const batch = this.buffer.slice(startIdx, startIdx + UPLOAD_BATCH_SIZE);
    if (batch.length === 0) return;
    try {
      const res = await authedFetch(
        this.auth,
        `${this.apiBase}/v1/apps/${encodeURIComponent(this.appId)}/logs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries: batch }),
        },
      );
      if (res.status === 429) {
        const midnight = new Date();
        midnight.setUTCHours(24, 0, 0, 0);
        this.pausedUntil = midnight.getTime();
        return;
      }
      // Transient failures (5xx, 408) keep the watermark and retry next
      // interval. Any other refusal (400, 404 unknown app, ...) is permanent
      // for this batch: skip it so it can't block every later entry.
      if (res.status >= 500 || res.status === 408) return;
      this.uploadedThrough = evicted + startIdx + batch.length;
      this.saveToStorage();
    } catch {
      // Network failure or 401 (session dropped): watermark unchanged — will
      // retry next interval once signed in.
    }
  }

  destroy() {
    if (this.uploadTimer) clearInterval(this.uploadTimer);
  }
}
