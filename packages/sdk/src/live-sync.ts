import type { LiveChannel } from './live-channel.js';
import {
  LiveError,
  type LiveSnapshot,
  type LiveSyncOptions,
  type LiveTransferInfo,
} from './live-types.js';
import type { Unsubscribe } from './types.js';

const FORMAT = 'fas.live.store/1';
function encoded(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    if (text !== undefined) return text;
  } catch {
    /* invalid local data */
  }
  throw new LiveError('invalid_snapshot');
}

/** Explicit local-store exchange. Owns the channel's exclusive receive handler. */
export class LiveSync<T> {
  private readonly off: Unsubscribe[] = [];
  private readonly control = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private applying = false;
  private changedDuringApply = false;
  private pushing = false;
  private dirty = false;
  private closed = false;
  private knownPeers = new Set<string>();
  constructor(
    private readonly channel: LiveChannel,
    private readonly options: LiveSyncOptions<T>,
  ) {
    if (
      !/^[A-Za-z0-9._~-]{1,64}$/.test(options.schema) ||
      !Number.isInteger(options.version) ||
      options.version < 1
    )
      throw new LiveError('invalid_schema');
    if (
      options.debounceMs !== undefined &&
      (!Number.isFinite(options.debounceMs) ||
        options.debounceMs < 100 ||
        options.debounceMs > 10_000)
    )
      throw new LiveError('invalid_debounce');
    try {
      this.off.push(channel.receive((value, info) => this.receive(value, info)));
      this.off.push(channel.onClose(() => this.close()));
      if (options.subscribe)
        this.off.push(
          options.subscribe(() => {
            if (this.applying) this.changedDuringApply = true;
            else this.schedule();
          }),
        );
      this.off.push(
        channel.onPeers((peers) => {
          const ids = peers.filter((peer) => peer.id !== channel.peerId).map((peer) => peer.id);
          if (ids.some((id) => !this.knownPeers.has(id))) this.schedule();
          this.knownPeers = new Set(ids);
        }),
      );
    } catch (error) {
      this.close();
      throw error;
    }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.control.abort();
    clearTimeout(this.timer);
    for (const off of this.off) off();
  }
  async push(peerId?: string): Promise<void> {
    if (this.closed) throw new LiveError('sync_closed');
    if (this.pushing) throw new LiveError('transfer_busy');
    this.pushing = true;
    try {
      const snapshot = await this.options.read({ signal: this.control.signal });
      if (this.control.signal.aborted) throw new LiveError('cancelled');
      this.validate(snapshot);
      if (this.control.signal.aborted) throw new LiveError('cancelled');
      const targets = peerId
        ? [peerId]
        : this.channel.peers
            .filter((peer) => peer.id !== this.channel.peerId)
            .map((peer) => peer.id);
      if (!targets.length) throw new LiveError('recipient_unavailable');
      for (const target of targets)
        await this.channel.transfer(
          target,
          {
            format: FORMAT,
            schema: this.options.schema,
            version: this.options.version,
            snapshot,
          },
          { signal: this.control.signal },
        );
    } finally {
      this.pushing = false;
      if (this.dirty && !this.closed) this.schedule();
    }
  }
  private schedule(): void {
    if (this.closed) return;
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.pushing || !this.channel.peers.some((peer) => peer.id !== this.channel.peerId))
        return;
      this.dirty = false;
      void this.push().catch((error) => {
        try {
          this.options.onError?.(error instanceof LiveError ? error : new LiveError('sync_failed'));
        } catch {
          /* observer isolation */
        }
      });
    }, this.options.debounceMs ?? 500);
  }
  private validate(snapshot: unknown): asserts snapshot is LiveSnapshot<T> {
    const value = snapshot as LiveSnapshot<T> | null;
    if (
      !value ||
      typeof value.revision !== 'string' ||
      !value.revision ||
      value.revision.length > 256 ||
      !this.options.validate(value.data)
    )
      throw new LiveError('invalid_snapshot');
    encoded(value);
  }
  private async receive(value: unknown, info: LiveTransferInfo): Promise<void> {
    const active = () => {
      if (this.closed || info.signal.aborted) throw new LiveError('cancelled');
    };
    active();
    const message = value as {
      format?: unknown;
      schema?: unknown;
      version?: unknown;
      snapshot?: unknown;
    } | null;
    if (
      !message ||
      message.format !== FORMAT ||
      message.schema !== this.options.schema ||
      message.version !== this.options.version
    )
      throw new LiveError('incompatible_schema');
    this.validate(message.snapshot);
    active();
    const incoming = message.snapshot;
    const original = await this.options.read({ signal: info.signal });
    active();
    this.validate(original);
    active();
    const currentText = encoded(original);
    let snapshot = incoming;
    let order = this.options.compare(incoming.revision, original.revision);
    if (order === 'equal' && encoded(incoming.data) !== encoded(original.data)) order = 'conflict';
    if (order === 'equal') return;
    if (order === 'older') throw new LiveError('stale_snapshot');
    if (order === 'conflict') {
      if (!this.options.merge) throw new LiveError('conflict');
      active();
      snapshot = await this.options.merge(incoming, original, {
        from: info.from,
        signal: info.signal,
      });
      active();
      this.validate(snapshot);
      active();
      if (encoded(snapshot) === currentText) return;
      const mergedOrder = this.options.compare(snapshot.revision, original.revision);
      if (mergedOrder !== 'newer') throw new LiveError('invalid_merge');
    } else if (order !== 'newer') throw new LiveError('invalid_revision_order');
    active();
    const latest = await this.options.read({ signal: info.signal });
    active();
    this.validate(latest);
    active();
    if (encoded(latest) !== currentText) throw new LiveError('local_changed');
    if (this.closed || info.signal.aborted) throw new LiveError('cancelled');
    this.applying = true;
    this.changedDuringApply = false;
    try {
      if (
        (await this.options.apply(snapshot, {
          from: info.from,
          signal: info.signal,
          expectedRevision: latest.revision,
        })) === false
      )
        throw new LiveError('local_changed');
      if (this.closed || info.signal.aborted) throw new LiveError('cancelled');
      const applied = await this.options.read({ signal: info.signal });
      active();
      this.validate(applied);
      if (encoded(applied) !== encoded(snapshot)) throw new LiveError('apply_not_confirmed');
    } finally {
      this.applying = false;
      if (this.changedDuringApply && !this.closed && !info.signal.aborted) {
        this.changedDuringApply = false;
        // Remote writes often notify subscribers. Only a genuinely different
        // local snapshot needs another exchange, including edits during await apply.
        try {
          const changed = await this.options.read({ signal: info.signal });
          active();
          this.validate(changed);
          if (encoded(changed) !== encoded(snapshot)) this.schedule();
        } catch {
          /* the original application error remains authoritative */
        }
      }
    }
  }
}
