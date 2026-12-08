import type { Unsubscribe } from './types.js';

export type LiveState = 'connecting' | 'open' | 'closed' | 'error';
export interface LivePeer {
  id: string;
  label: string;
}
export interface LiveMessage<T = unknown> {
  id: string;
  from: string;
  data: T;
}
export interface LiveJoinOptions {
  /** Abort activation while code loads, or close the active channel. */
  signal?: AbortSignal;
  label?: string;
  /** Inactivity closes the channel. Default two minutes; maximum fifteen minutes. */
  idleTimeoutMs?: number;
}
export class LiveError extends Error {
  constructor(readonly code: string) {
    super(`Live transfer: ${code}`);
    this.name = 'LiveError';
  }
}
export interface LiveTransferInfo {
  id: string;
  from: string;
  metadata?: unknown;
  signal: AbortSignal;
}
export interface LiveTransferOptions {
  signal?: AbortSignal;
  metadata?: unknown;
}
export type LiveReceiver = (value: unknown, info: LiveTransferInfo) => void | Promise<void>;
export interface LivePort {
  readonly peerId: string | null;
  readonly peers: LivePeer[];
  readonly state: LiveState;
  send(data: unknown, to?: string): string;
  onMessage(listener: (message: LiveMessage) => void): Unsubscribe;
  onPeers(listener: (peers: LivePeer[]) => void): Unsubscribe;
  onConnectionState(listener: (state: LiveState) => void): Unsubscribe;
  onError?(listener: (error: LiveError) => void): Unsubscribe;
}
export interface LiveSnapshot<T> {
  revision: string;
  data: T;
}
export interface LiveSyncOptions<T> {
  schema: string;
  version: number;
  read(context?: { signal: AbortSignal }): LiveSnapshot<T> | Promise<LiveSnapshot<T>>;
  validate(value: unknown): value is T;
  /** Apps own revision ordering. Concurrent changes must return conflict. */
  compare(incoming: string, local: string): 'newer' | 'equal' | 'older' | 'conflict';
  /** Resolve concurrent changes explicitly; omission rejects the transfer. */
  merge?(
    incoming: LiveSnapshot<T>,
    local: LiveSnapshot<T>,
    context: { from: string; signal: AbortSignal },
  ): LiveSnapshot<T> | Promise<LiveSnapshot<T>>;
  /** Atomically apply only if the current revision still equals expectedRevision. False refuses a raced edit. */
  apply(
    snapshot: LiveSnapshot<T>,
    context: { from: string; signal: AbortSignal; expectedRevision: string },
    // biome-ignore lint/suspicious/noConfusingVoidType: optional void apply callbacks may explicitly refuse with false.
  ): boolean | void | Promise<boolean | void>;
  subscribe?(changed: () => void): Unsubscribe;
  debounceMs?: number;
  onError?(error: LiveError): void;
}
export const LIVE_MAX_TRANSFER_BYTES = 4 * 1024 * 1024;
export const LIVE_TRANSFER_TIMEOUT_MS = 120_000;
export const LIVE_MAX_FRAME_BYTES = 16 * 1024;
export const LIVE_SESSION_MS = 15 * 60_000;
export const LIVE_IDLE_MS = 120_000;

export function liveId(): string {
  return crypto.randomUUID();
}
export function emitLive<T>(listeners: Iterable<(value: T) => void>, value: T): void {
  for (const listener of listeners) {
    try {
      listener(value);
    } catch {
      /* isolate app observers */
    }
  }
}
