import type { Context, MiddlewareHandler } from 'hono';
import type { Env } from '../types.js';
import { appExists } from './apps.js';
import { checkAndBump, d1UsageStore, dayKey } from './proxy-rate-limit.js';

export const PROXY_RECEIPT_HEADER = 'X-FAS-Request-Id';
export const PROXY_ATTEMPT_HEADER = 'X-FAS-Attempt-Id';
export const PROXY_RECORDING_HEADER = 'X-FAS-Receipt-State';
export const LOG_ROWS_PER_USER = 5000;
export const opaqueAttempt = (value: unknown): string | null =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null;

type Ctx = Context<{ Bindings: Env }>;
export type ProxyStage =
  | 'auth'
  | 'configuration'
  | 'path'
  | 'allowlist'
  | 'grant'
  | 'quota'
  | 'secret'
  | 'request_size'
  | 'refresh'
  | 'upstream'
  | 'response_size';
interface Receipt {
  proxyReceiptId: string;
  attemptId: string | null;
  userId?: string;
  startedAt: number;
  stage: ProxyStage;
  provider: string;
  refreshAttempts: number;
  upstreamStatuses: number[];
  failureCode?: string;
}
const receipts = new WeakMap<Ctx, Receipt>();

/** Values come only from static platform classifications, never exception prose. */
export function proxyFailure(c: Ctx, code: string) {
  const receipt = receipts.get(c);
  if (receipt) receipt.failureCode = code;
}

/** Called only for a registered connected provider with an adopted contract. */
export function proxyDiagnosticHeaders(c: Ctx): Record<string, string> {
  const receipt = receipts.get(c);
  return receipt
    ? {
        [PROXY_RECEIPT_HEADER]: receipt.proxyReceiptId,
        ...(receipt.attemptId ? { [PROXY_ATTEMPT_HEADER]: receipt.attemptId } : {}),
      }
    : {};
}

export function proxyStage(c: Ctx, stage: ProxyStage) {
  const receipt = receipts.get(c);
  if (receipt) receipt.stage = stage;
}
export function proxyPrincipal(c: Ctx, userId: string) {
  const receipt = receipts.get(c);
  if (receipt) receipt.userId = userId;
}
export function proxyProvider(c: Ctx, provider: string) {
  const receipt = receipts.get(c);
  // Only platform-known provider labels, never an arbitrary incoming hostname.
  if (receipt) receipt.provider = provider;
}
export function proxyRefresh(c: Ctx) {
  const receipt = receipts.get(c);
  if (receipt) {
    receipt.stage = 'refresh';
    receipt.refreshAttempts++;
  }
}
export function proxyUpstream(c: Ctx, status: number) {
  const receipt = receipts.get(c);
  if (receipt && receipt.upstreamStatuses.length < 2) receipt.upstreamStatuses.push(status);
}

async function record(c: Ctx, receipt: Receipt): Promise<string> {
  if (!receipt.userId) return 'unattributed';
  const now = Date.now();
  const appId = c.req.param('appId')!;
  if (!(await appExists(c.env, appId))) return 'unattributed';
  const quota = await checkAndBump(d1UsageStore(c.env.DB), {
    appId: `logs-user:${receipt.userId}`,
    dailyLimit: LOG_ROWS_PER_USER,
    nowMs: now,
    denominator: 1,
  });
  if (!quota.allowed) {
    await c.env.DB.prepare(`INSERT INTO proxy_receipt_gaps(app_id,user_id,day,count) VALUES(?1,?2,?3,1)
      ON CONFLICT(app_id,user_id,day) DO UPDATE SET count=count+1`)
      .bind(appId, receipt.userId, dayKey(now))
      .run();
    return 'quota_limited';
  }
  const status = c.res.status;
  const data = {
    schemaVersion: 1,
    proxyReceiptId: receipt.proxyReceiptId,
    attemptId: receipt.attemptId,
    method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(c.req.method)
      ? c.req.method
      : 'OTHER',
    provider: receipt.provider,
    route: '/v1/apps/:appId/proxy/:host/*',
    status,
    stage: receipt.stage,
    code:
      status >= 400 ? (receipt.failureCode ?? `${receipt.stage}_${status}`) : 'transport_completed',
    durationMs: Math.max(0, now - receipt.startedAt),
    refreshAttempts: receipt.refreshAttempts,
    upstreamStatuses: receipt.upstreamStatuses,
  };
  // No body, URL, exception prose, auth material or caller-selected provenance.
  const json = JSON.stringify(data);
  if (new TextEncoder().encode(json).byteLength > 2048) return 'unavailable';
  await c.env.DB.prepare(`INSERT INTO app_logs(app_id,user_id,ts,level,category,message,data,ingested_at,provenance,receipt_id,attempt_id)
    VALUES(?1,?2,?3,?4,'proxy.transport','Proxy transport receipt',?5,?3,'proxy',?6,?7)`)
    .bind(
      appId,
      receipt.userId,
      now,
      status >= 400 ? 'warn' : 'info',
      json,
      receipt.proxyReceiptId,
      receipt.attemptId,
    )
    .run();
  return 'recorded';
}

/** Runs outside the route's error handling so every response receives a receipt. */
export const proxyReceiptMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const receipt: Receipt = {
    proxyReceiptId: crypto.randomUUID(),
    attemptId: opaqueAttempt(c.req.header(PROXY_ATTEMPT_HEADER)),
    startedAt: Date.now(),
    stage: 'auth',
    provider: 'unresolved',
    refreshAttempts: 0,
    upstreamStatuses: [],
  };
  receipts.set(c, receipt);
  try {
    await next();
  } finally {
    let state = 'unavailable';
    try {
      state = await record(c, receipt);
    } catch {
      /* Recording cannot change or retry a request. */
    }
    c.header(PROXY_RECEIPT_HEADER, receipt.proxyReceiptId);
    c.header(PROXY_RECORDING_HEADER, state);
    receipts.delete(c);
  }
};
