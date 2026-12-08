import {
  LIVE_MAX_TRANSFER_BYTES,
  LIVE_TRANSFER_TIMEOUT_MS,
  LiveError,
  type LivePort,
  type LiveReceiver,
  type LiveTransferInfo,
  type LiveTransferOptions,
  liveId,
} from './live-types.js';
import type { Unsubscribe } from './types.js';

const PROTOCOL = 'fas.live.transfer/1';
const CHUNK_BYTES = 8192;
const ACK_MS = 5000;
type Frame = {
  protocol: typeof PROTOCOL;
  transferId: string;
  type: string;
  [key: string]: unknown;
};
interface Incoming {
  id: string;
  from: string;
  bytes: number;
  hash: string;
  chunks: Uint8Array[];
  next: number;
  size: number;
  info: LiveTransferInfo;
  control: AbortController;
  timer: ReturnType<typeof setTimeout>;
  finishing?: Promise<void>;
}
interface Waiter {
  from: string;
  expect: string;
  resolve(): void;
  reject(error: LiveError): void;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const value = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}
function decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}
function failure(error: unknown): LiveError {
  return error instanceof LiveError ? error : new LiveError('transfer_failed');
}

/** JSON handoff with bounded memory and receiver-application acknowledgement. */
export class LiveTransfers {
  private receiver: LiveReceiver | undefined;
  private incoming = new Map<string, Incoming>();
  private completed = new Map<string, string>();
  private waiters = new Map<string, Waiter>();
  private sending: AbortController | undefined;
  private readonly off: Unsubscribe[];
  constructor(private readonly channel: LivePort) {
    this.off = [
      channel.onMessage((message) => {
        void this.message(message.from, message.data);
      }),
      channel.onConnectionState((state) => {
        if (state !== 'open') this.abort();
      }),
    ];
    if (channel.onError)
      this.off.push(
        channel.onError((error) => {
          for (const waiter of this.waiters.values()) waiter.reject(error);
        }),
      );
    this.off.push(
      channel.onPeers((peers) => {
        for (const transfer of this.incoming.values()) {
          if (!peers.some((peer) => peer.id === transfer.from))
            this.discard(transfer, 'recipient_unavailable');
        }
        for (const waiter of this.waiters.values()) {
          if (!peers.some((peer) => peer.id === waiter.from))
            waiter.reject(new LiveError('recipient_unavailable'));
        }
      }),
    );
  }
  receive(handler: LiveReceiver): Unsubscribe {
    if (this.receiver) throw new LiveError('receiver_registered');
    this.receiver = handler;
    return () => {
      if (this.receiver !== handler) return;
      this.receiver = undefined;
      for (const transfer of this.incoming.values()) this.discard(transfer, 'receiver_closed');
    };
  }
  close(): void {
    this.abort();
    this.receiver = undefined;
    for (const off of this.off) off();
    this.completed.clear();
  }
  private abort(): void {
    this.sending?.abort();
    for (const waiter of this.waiters.values()) waiter.reject(new LiveError('disconnected'));
    this.waiters.clear();
    for (const transfer of this.incoming.values()) {
      clearTimeout(transfer.timer);
      transfer.control.abort();
    }
    this.incoming.clear();
    this.completed.clear();
  }
  async send(peerId: string, value: unknown, options: LiveTransferOptions = {}): Promise<void> {
    if (this.sending) throw new LiveError('transfer_busy');
    if (this.channel.state !== 'open') throw new LiveError('not_connected');
    if (options.signal?.aborted) throw new LiveError('cancelled');
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      throw new LiveError('invalid_payload');
    }
    if (serialized === undefined) throw new LiveError('invalid_payload');
    const bytes = new TextEncoder().encode(serialized);
    if (bytes.length > LIVE_MAX_TRANSFER_BYTES) throw new LiveError('transfer_too_large');
    const transferId = liveId(),
      control = new AbortController();
    this.sending = control;
    const abort = () => control.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, LIVE_TRANSFER_TIMEOUT_MS);
    try {
      const hash = await digest(bytes);
      this.check(control.signal);
      await this.exchange(
        peerId,
        transferId,
        'accept',
        { type: 'offer', bytes: bytes.length, hash, metadata: options.metadata },
        control.signal,
      );
      let sequence = 0;
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES, sequence++) {
        await this.pause(125, control.signal);
        await this.exchange(
          peerId,
          transferId,
          `chunk:${sequence}`,
          {
            type: 'chunk',
            sequence,
            content: base64(bytes.subarray(offset, offset + CHUNK_BYTES)),
          },
          control.signal,
        );
      }
      await this.exchange(peerId, transferId, 'done', { type: 'end' }, control.signal);
    } catch (error) {
      this.safe(peerId, transferId, { type: 'cancel' });
      throw control.signal.aborted ? new LiveError('cancelled') : failure(error);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (this.sending === control) this.sending = undefined;
    }
  }
  private check(signal: AbortSignal): void {
    if (signal.aborted) throw new LiveError('cancelled');
  }
  private pause(ms: number, signal: AbortSignal): Promise<void> {
    this.check(signal);
    return new Promise((resolve, reject) => {
      const finish = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      const abort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(new LiveError('cancelled'));
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  private async exchange(
    to: string,
    id: string,
    expect: string,
    data: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      this.check(signal);
      try {
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: LiveError) => {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            this.waiters.delete(id);
            if (error) reject(error);
            else resolve();
          };
          const abort = () => finish(new LiveError('cancelled'));
          const timer = setTimeout(() => finish(new LiveError('ack_timeout')), ACK_MS);
          this.waiters.set(id, { from: to, expect, resolve: () => finish(), reject: finish });
          signal.addEventListener('abort', abort, { once: true });
          try {
            this.channel.send({ protocol: PROTOCOL, transferId: id, ...data }, to);
          } catch (error) {
            finish(failure(error));
          }
        });
        return;
      } catch (error) {
        if (!(error instanceof LiveError) || error.code !== 'ack_timeout' || attempt === 2)
          throw error;
      }
    }
  }
  private safe(to: string, id: string, data: Record<string, unknown>): void {
    try {
      this.channel.send({ protocol: PROTOCOL, transferId: id, ...data }, to);
    } catch {
      /* unavailable peer: sender gets bounded timeout */
    }
  }
  private discard(transfer: Incoming, code: string): void {
    clearTimeout(transfer.timer);
    transfer.control.abort();
    this.incoming.delete(transfer.id);
    this.safe(transfer.from, transfer.id, { type: 'reject', error: code });
  }
  private async message(from: string, value: unknown): Promise<void> {
    const frame = value as Frame | null;
    if (
      !frame ||
      frame.protocol !== PROTOCOL ||
      typeof frame.transferId !== 'string' ||
      frame.transferId.length > 80
    )
      return;
    const id = frame.transferId,
      waiter = this.waiters.get(id);
    if (frame.type === 'ack' && waiter?.from === from && waiter.expect === frame.stage) {
      waiter.resolve();
      return;
    }
    if (frame.type === 'reject' && waiter?.from === from) {
      waiter.reject(new LiveError(typeof frame.error === 'string' ? frame.error : 'rejected'));
      return;
    }
    if (frame.type === 'offer') {
      if (this.completed.get(id) === from) {
        this.safe(from, id, { type: 'reject', error: 'already_completed' });
        return;
      }
      const previous = this.incoming.get(id);
      if (previous) {
        if (previous.from === from) this.safe(from, id, { type: 'ack', stage: 'accept' });
        return;
      }
      if (
        !this.receiver ||
        this.incoming.size ||
        !Number.isInteger(frame.bytes) ||
        Number(frame.bytes) < 1 ||
        Number(frame.bytes) > LIVE_MAX_TRANSFER_BYTES ||
        typeof frame.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(frame.hash)
      ) {
        this.safe(from, id, {
          type: 'reject',
          error: this.receiver ? 'transfer_busy_or_invalid' : 'not_receiving',
        });
        return;
      }
      const control = new AbortController();
      const transfer: Incoming = {
        id,
        from,
        bytes: Number(frame.bytes),
        hash: frame.hash,
        chunks: [],
        next: 0,
        size: 0,
        control,
        info: { id, from, metadata: frame.metadata, signal: control.signal },
        timer: setTimeout(
          () => this.discard(transfer, 'transfer_timeout'),
          LIVE_TRANSFER_TIMEOUT_MS,
        ),
      };
      this.incoming.set(id, transfer);
      this.safe(from, id, { type: 'ack', stage: 'accept' });
      return;
    }
    const transfer = this.incoming.get(id);
    if (transfer?.from !== from) {
      if (frame.type === 'end' && this.completed.get(id) === from)
        this.safe(from, id, { type: 'ack', stage: 'done' });
      return;
    }
    if (frame.type === 'cancel') {
      clearTimeout(transfer.timer);
      transfer.control.abort();
      this.incoming.delete(id);
      return;
    }
    if (frame.type === 'chunk') {
      if (
        transfer.finishing ||
        !Number.isInteger(frame.sequence) ||
        typeof frame.content !== 'string' ||
        frame.content.length > 11000
      ) {
        this.discard(transfer, 'invalid_chunk');
        return;
      }
      if (Number(frame.sequence) < transfer.next) {
        this.safe(from, id, { type: 'ack', stage: `chunk:${frame.sequence}` });
        return;
      }
      if (frame.sequence !== transfer.next) {
        this.discard(transfer, 'invalid_sequence');
        return;
      }
      let bytes: Uint8Array;
      try {
        bytes = decode(frame.content);
      } catch {
        this.discard(transfer, 'invalid_chunk');
        return;
      }
      if (
        !bytes.length ||
        bytes.length !== Math.min(CHUNK_BYTES, transfer.bytes - transfer.size) ||
        transfer.size + bytes.length > transfer.bytes
      ) {
        this.discard(transfer, 'invalid_chunk');
        return;
      }
      transfer.chunks.push(bytes);
      transfer.size += bytes.length;
      transfer.next++;
      this.safe(from, id, { type: 'ack', stage: `chunk:${frame.sequence}` });
      return;
    }
    if (frame.type === 'end') {
      if (transfer.finishing) return;
      transfer.finishing = this.finish(transfer);
      await transfer.finishing;
    }
  }
  private async finish(transfer: Incoming): Promise<void> {
    try {
      if (transfer.size !== transfer.bytes) throw new LiveError('incomplete_transfer');
      const bytes = new Uint8Array(transfer.size);
      let offset = 0;
      for (const chunk of transfer.chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      if ((await digest(bytes)) !== transfer.hash) throw new LiveError('checksum_mismatch');
      this.check(transfer.control.signal);
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      await this.receiver?.(value, transfer.info);
      this.check(transfer.control.signal);
      clearTimeout(transfer.timer);
      this.incoming.delete(transfer.id);
      this.completed.set(transfer.id, transfer.from);
      if (this.completed.size > 64) this.completed.delete(this.completed.keys().next().value!);
      this.safe(transfer.from, transfer.id, { type: 'ack', stage: 'done' });
    } catch (error) {
      this.discard(transfer, failure(error).code);
    }
  }
}
