import type { Auth } from './auth.js';
import type { LiveChannel } from './live-channel.js';
import { LIVE_SESSION_MS, LiveError, type LiveJoinOptions } from './live-types.js';

export type { LiveChannel } from './live-channel.js';
export type { LiveSync } from './live-sync.js';
export type {
  LiveJoinOptions,
  LiveMessage,
  LivePeer,
  LiveReceiver,
  LiveSnapshot,
  LiveState,
  LiveSyncOptions,
  LiveTransferInfo,
  LiveTransferOptions,
} from './live-types.js';
export {
  LIVE_IDLE_MS,
  LIVE_MAX_FRAME_BYTES,
  LIVE_MAX_TRANSFER_BYTES,
  LIVE_SESSION_MS,
  LIVE_TRANSFER_TIMEOUT_MS,
  LiveError,
} from './live-types.js';

/** No connection or protocol-code download occurs until the app explicitly calls join(). */
export class Live {
  constructor(
    private readonly appId: string,
    private readonly apiBase: string,
    private readonly auth: Auth,
  ) {}
  async join(topic: string, options: LiveJoinOptions = {}): Promise<LiveChannel> {
    if (!/^[A-Za-z0-9._~-]{1,64}$/.test(topic)) throw new LiveError('invalid_topic');
    const principal = this.auth.user?.id;
    if (!principal || !this.auth.token) throw new LiveError('signed_out');
    const snapshot = { ...options };
    if (
      snapshot.label !== undefined &&
      (typeof snapshot.label !== 'string' || snapshot.label.length > 64)
    )
      throw new LiveError('invalid_label');
    if (
      snapshot.idleTimeoutMs !== undefined &&
      (!Number.isFinite(snapshot.idleTimeoutMs) ||
        snapshot.idleTimeoutMs < 1000 ||
        snapshot.idleTimeoutMs > LIVE_SESSION_MS)
    )
      throw new LiveError('invalid_idle_timeout');
    if (snapshot.signal?.aborted) throw new LiveError('cancelled');
    const { LiveChannel } = await import('./live-channel.js');
    if (snapshot.signal?.aborted) throw new LiveError('cancelled');
    if (this.auth.user?.id !== principal || !this.auth.token)
      throw new LiveError('account_changed');
    return new LiveChannel(this.appId, this.apiBase, this.auth, topic, snapshot);
  }
}
