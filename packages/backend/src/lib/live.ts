/** Shared backend limits for the opt-in, ephemeral account relay (#957). */
export const LIVE_LIMITS = {
  maxFrameBytes: 16 * 1024,
  messagesPerSecond: 20,
  accountMessagesPerSecond: 80,
  accountBytesPerSecond: 512 * 1024,
  socketsPerTopic: 8,
  socketsPerAccount: 16,
  topicsPerAccount: 8,
  ticketSeconds: 30,
  leaseMs: 15 * 60 * 1000,
  wireBytesPerLease: 16 * 1024 * 1024,
  framesPerLease: 4096,
  rateLimitStrikes: 3,
  joinsPerDay: 64,
} as const;

export const LIVE_TOPIC_RE = /^[A-Za-z0-9._~-]{1,64}$/;
export const LIVE_ID_RE = /^[A-Za-z0-9._~-]{1,80}$/;

export interface LiveTicket {
  typ: 'live';
  appId: string;
  uid: string;
  topic: string;
  label: string;
  exp: number;
  leaseUntil: number;
}
