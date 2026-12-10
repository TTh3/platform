import type { LogEntry } from './logger.js';

export const LOG_MEMORY_LIMIT = 200;
export const LOG_STORAGE_LIMIT = 500;
export const LOG_PARTITION_LIMIT = 5;
export const LOG_ENTRY_BYTES = 16 * 1024;
export const LOG_PARTITION_BYTES = 64 * 1024;
export const LOG_TOTAL_BYTES = 256 * 1024;

/** A queue's identity is internal; it is never sent as client-selected attribution. */
export interface LogQueue {
  principal: string;
  buffer: LogEntry[];
  evicted: number;
  uploadedThrough: number;
  pausedUntil: number;
  sessionLogged: boolean;
  dropped: number;
  uploading: Promise<void> | null;
}

export function newLogQueue(principal: string): LogQueue {
  return {
    principal,
    buffer: [],
    evicted: 0,
    uploadedThrough: 0,
    pausedUntil: 0,
    sessionLogged: false,
    dropped: 0,
    uploading: null,
  };
}

export function logBytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Copy to JSON once: later caller mutation must not grow an already-bounded queue. */
export function copyLogEntry(entry: LogEntry): LogEntry | null {
  try {
    const raw = JSON.stringify(entry);
    return logBytes(raw) <= LOG_ENTRY_BYTES ? (JSON.parse(raw) as LogEntry) : null;
  } catch {
    return null;
  }
}

export function trimLogQueue(queue: LogQueue): void {
  while (
    queue.buffer.length > LOG_MEMORY_LIMIT ||
    logBytes(JSON.stringify(queue.buffer)) > LOG_PARTITION_BYTES - 1024
  ) {
    queue.buffer.shift();
    queue.evicted++;
    queue.dropped++;
  }
}

const prefix = (appId: string) => `fas_logs:v2:${encodeURIComponent(appId)}:`;
export const logStorageKey = (appId: string, principal: string) =>
  `${prefix(appId)}${encodeURIComponent(principal)}`;

/** Unknown-owner v1 payloads cannot be migrated to the next signed-in account. */
export function discardLegacyLogs(appId: string): void {
  try {
    localStorage.removeItem(`fas_logs:${appId}`);
  } catch {
    /* Storage is optional. */
  }
}

function validEntry(value: unknown): value is LogEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as Partial<LogEntry>;
  return (
    typeof e.ts === 'number' &&
    Number.isFinite(e.ts) &&
    typeof e.message === 'string' &&
    typeof e.category === 'string' &&
    ['debug', 'info', 'warn', 'error'].includes(e.level ?? '')
  );
}

export function loadLogQueue(appId: string, principal: string): LogQueue {
  const queue = newLogQueue(principal);
  try {
    const raw = localStorage.getItem(logStorageKey(appId, principal));
    if (!raw || logBytes(raw) > LOG_PARTITION_BYTES) return queue;
    const saved = JSON.parse(raw);
    if (
      saved?.version !== 2 ||
      saved.principal !== principal ||
      !Array.isArray(saved.entries) ||
      saved.entries.length > LOG_STORAGE_LIMIT ||
      !saved.entries.every(
        (entry: unknown) => validEntry(entry) && logBytes(JSON.stringify(entry)) <= LOG_ENTRY_BYTES,
      )
    )
      return queue;
    queue.buffer = saved.entries;
    queue.uploadedThrough = Number.isInteger(saved.uploaded)
      ? Math.max(0, Math.min(saved.uploaded, queue.buffer.length))
      : 0;
    queue.pausedUntil =
      typeof saved.pausedUntil === 'number' && Number.isFinite(saved.pausedUntil)
        ? saved.pausedUntil
        : 0;
    queue.dropped = Number.isInteger(saved.dropped) ? Math.max(0, saved.dropped) : 0;
    trimLogQueue(queue);
    queue.sessionLogged = false;
  } catch {
    /* Corrupt/unavailable storage leaves an empty isolated queue. */
  }
  return queue;
}

/** Distinct account keys avoid whole-app read/modify/write clobbering across tabs. */
export function saveLogQueue(appId: string, queue: LogQueue, activePrincipal: string): string[] {
  const removed: string[] = [];
  try {
    const key = logStorageKey(appId, queue.principal);
    const raw = JSON.stringify({
      version: 2,
      principal: queue.principal,
      entries: queue.buffer,
      uploaded: Math.max(0, Math.min(queue.uploadedThrough - queue.evicted, queue.buffer.length)),
      pausedUntil: queue.pausedUntil,
      dropped: queue.dropped,
      touched: Date.now(),
    });
    if (logBytes(raw) > LOG_PARTITION_BYTES) return removed;
    const stored: { key: string; bytes: number; touched: number; active: boolean }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const candidate = localStorage.key(i);
      if (!candidate?.startsWith(prefix(appId)) || candidate === key) continue;
      const value = localStorage.getItem(candidate) ?? '';
      let touched = 0;
      try {
        touched = Number(JSON.parse(value)?.touched) || 0;
      } catch {
        /* Evict invalid data first. */
      }
      stored.push({
        key: candidate,
        bytes: logBytes(value),
        touched,
        active: candidate === logStorageKey(appId, activePrincipal),
      });
    }
    stored.sort(
      (a, b) =>
        Number(a.active) - Number(b.active) || a.touched - b.touched || a.key.localeCompare(b.key),
    );
    let bytes = logBytes(raw) + stored.reduce((sum, item) => sum + item.bytes, 0);
    while (stored.length >= LOG_PARTITION_LIMIT || bytes > LOG_TOTAL_BYTES) {
      const oldest = stored.shift();
      if (!oldest) break;
      localStorage.removeItem(oldest.key);
      removed.push(oldest.key);
      bytes -= oldest.bytes;
    }
    localStorage.setItem(key, raw);
  } catch {
    /* Quota/unavailable storage never prevents logging or recurses. */
  }
  return removed;
}

export function removeLogQueue(appId: string, principal: string): void {
  try {
    localStorage.removeItem(logStorageKey(appId, principal));
  } catch {
    /* Memory was cleared. */
  }
}
