import { opaqueAttempt } from './proxy-receipts.js';

/** Owner authorization is performed by the route before this bounded reader. */
export async function structuredLogs(db: D1Database, appId: string, query: URLSearchParams) {
  const where = ['app_id = ?', 'ingested_at >= ?'];
  const args: unknown[] = [appId, Date.now() - 7 * 86400000];
  for (const [param, column] of [
    ['receipt_id', 'receipt_id'],
    ['attempt_id', 'attempt_id'],
  ] as const) {
    const value = query.get(param);
    if (value !== null) {
      const id = opaqueAttempt(value);
      if (!id) return { error: 'invalid diagnostic identity' };
      where.push(`${column} = ?`);
      args.push(id);
    }
  }
  const cursor = query.get('cursor');
  if (cursor !== null) {
    if (!/^\d{1,15}$/.test(cursor) || !Number.isSafeInteger(Number(cursor)) || Number(cursor) < 1)
      return { error: 'invalid cursor' };
    where.push('id < ?');
    args.push(Number(cursor));
  }
  const level = query.get('level');
  if (level) {
    if (!['debug', 'info', 'warn', 'error'].includes(level)) return { error: 'invalid level' };
    where.push('level = ?');
    args.push(level);
  }
  const limitRaw = Number(query.get('limit') ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.floor(limitRaw))) : 50;
  const result = await db
    .prepare(`SELECT id,ts,level,category,message,data,user_id,build_meta,provenance,receipt_id,attempt_id
    FROM app_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .bind(...args, limit + 1)
    .all<Record<string, unknown>>();
  const candidates = result.results ?? [];
  const logs: Record<string, unknown>[] = [];
  let bytes = 0;
  let hasMore = candidates.length > limit;
  for (const row of candidates.slice(0, limit)) {
    const parse = (value: unknown) => {
      if (typeof value !== 'string') return undefined;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return { unavailable: 'invalid_json' };
      }
    };
    let log: Record<string, unknown> = {
      id: row.id,
      ts: row.ts,
      level: row.level,
      category: row.category,
      message: row.message,
      data: parse(row.data),
      build: parse(row.build_meta),
      userId: row.user_id,
      provenance: row.provenance,
      proxyReceiptId: row.receipt_id,
      attemptId: row.attempt_id,
    };
    let size = new TextEncoder().encode(JSON.stringify(log)).byteLength;
    if (size > 32 * 1024) {
      // Old/imported oversized rows remain observable; don't emit partial JSON.
      log = {
        id: row.id,
        ts: row.ts,
        provenance: row.provenance,
        dataState: 'over_read_cap',
        byteCount: size,
      };
      size = new TextEncoder().encode(JSON.stringify(log)).byteLength;
    }
    if (logs.length && bytes + size > 40 * 1024) {
      hasMore = true;
      break;
    }
    logs.push(log);
    bytes += size;
  }
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const gaps = await db
    .prepare(
      'SELECT COALESCE(SUM(count),0) AS count FROM proxy_receipt_gaps WHERE app_id = ? AND day >= ?',
    )
    .bind(appId, cutoff)
    .first<{ count: number }>();
  return {
    logs,
    page: { count: logs.length, hasMore, nextCursor: hasMore ? String(logs.at(-1)?.id) : null },
    coverage: {
      retentionDays: 7,
      recording: 'best_effort',
      quotaLimitedReceipts: gaps?.count ?? 0,
      missing: 'unknown_or_expired',
      note: 'Client events are observations, not trusted execution receipts. Unattributed requests have no durable row; storage failures may be uncounted.',
    },
  };
}
