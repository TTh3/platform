import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  RUNTIME_LIMITS,
  RUNTIME_SESSION_RE,
  type RuntimeMode,
  type RuntimeToolDefinition,
  runtimeLeaseMs,
  validateRuntimeTools,
} from '../../../sdk/src/runtime-protocol.js';
import { appExists } from '../lib/apps.js';
import { requireAppUser, requireConsoleUser } from '../lib/auth.js';
import { type RuntimeClient, runtimeClient, validateRuntimeClient } from '../lib/runtime-client.js';
import { signPayload, verifyPayload, verifySession } from '../lib/session.js';
import type { Env } from '../types.js';

interface RuntimeTicket {
  typ: 'runtime';
  mode?: RuntimeMode;
  uid: string;
  appId: string;
  sessionId: string;
  label: string;
  client?: RuntimeClient;
  tools: RuntimeToolDefinition[];
  issuedAt: number;
  activatedAt?: number;
  expiresAt: number;
  exp: number;
}
export const runtimeRoutes = new Hono<{ Bindings: Env }>();
// The production flag remains off until functional and cost release gates pass.
runtimeRoutes.use('/apps/:appId/runtime/*', async (c, next) => {
  if (c.env.RUNTIME_ENABLED !== '1' || !c.env.APP_RUNTIME)
    return c.json({ error: 'runtime_disabled' }, 503);
  c.header('Cache-Control', 'no-store');
  await next();
});
runtimeRoutes.use('/runtime/*', async (c, next) => {
  if (c.env.RUNTIME_ENABLED !== '1' || !c.env.APP_RUNTIME)
    return c.json({ error: 'runtime_disabled' }, 503);
  c.header('Cache-Control', 'no-store');
  await next();
});
runtimeRoutes.post(
  '/apps/:appId/runtime/ticket',
  bodyLimit({ maxSize: RUNTIME_LIMITS.maxFrameBytes }),
  async (c) => {
    const appId = c.req.param('appId');
    const user = await requireAppUser(c, appId);
    if (c.env.RUNTIME_RATE && !(await c.env.RUNTIME_RATE.limit({ key: user.id })).success)
      return c.json({ error: 'runtime_request_rate_limit' }, 429);
    if (user.aud !== appId) return c.json({ error: 'wrong_audience' }, 403);
    if (!(await appExists(c.env, appId))) return c.json({ error: 'unknown_app' }, 404);
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_options' }, 400);
    }
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'tools' && key !== 'label' && key !== 'mode') ||
      (body.mode !== undefined && body.mode !== 'while-open') ||
      (body.label !== undefined && (typeof body.label !== 'string' || body.label.length > 64)) ||
      !validateRuntimeTools(body.tools)
    )
      return c.json({ error: 'invalid_tools_or_options' }, 400);
    const session = await verifySession(
      c.req.header('authorization')!.slice(7),
      c.env.SESSION_SIGNING_KEY,
    );
    if (!session) return c.json({ error: 'invalid_session' }, 401);
    const now = Date.now();
    const ticket = await signPayload<RuntimeTicket>(
      {
        typ: 'runtime',
        ...(body.mode === 'while-open' ? { mode: 'while-open' as const } : {}),
        uid: user.id,
        appId,
        sessionId: crypto.randomUUID(),
        label: typeof body.label === 'string' ? body.label.trim() : '',
        client: runtimeClient(c.req.header('user-agent')),
        tools: body.tools,
        issuedAt: session.iat,
        activatedAt: now,
        expiresAt: Math.min(
          now + runtimeLeaseMs(body.mode === 'while-open' ? 'while-open' : 'manual'),
          session.exp * 1000,
        ),
        exp: Math.floor(now / 1000) + RUNTIME_LIMITS.ticketSeconds,
      },
      c.env.SESSION_SIGNING_KEY,
    );
    return c.json({ ticket, expiresInSeconds: RUNTIME_LIMITS.ticketSeconds });
  },
);
runtimeRoutes.get('/apps/:appId/runtime', async (c) => {
  if (c.env.RUNTIME_ENABLED !== '1' || !c.env.APP_RUNTIME)
    return c.json({ error: 'runtime_disabled' }, 503);
  const appId = c.req.param('appId');
  const origin = c.req.header('origin');
  if (origin && origin !== `https://${appId}.freeappstore.online`)
    return c.json({ error: 'wrong_origin' }, 403);
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket')
    return c.json({ error: 'expected_websocket' }, 400);
  const encoded = c.req.query('ticket');
  if (!encoded || encoded.length > 15000) return c.json({ error: 'invalid_ticket' }, 401);
  const ticket = await verifyPayload<RuntimeTicket>(encoded, c.env.SESSION_SIGNING_KEY);
  const now = Date.now();
  if (
    ticket?.typ !== 'runtime' ||
    ticket.appId !== appId ||
    (ticket.mode !== undefined && ticket.mode !== 'while-open') ||
    typeof ticket.uid !== 'string' ||
    !ticket.uid ||
    !RUNTIME_SESSION_RE.test(ticket.sessionId) ||
    typeof ticket.label !== 'string' ||
    ticket.label.length > 64 ||
    (ticket.client !== undefined && !validateRuntimeClient(ticket.client)) ||
    !validateRuntimeTools(ticket.tools) ||
    !Number.isFinite(ticket.exp) ||
    ticket.exp * 1000 <= now ||
    !Number.isFinite(ticket.expiresAt) ||
    ticket.expiresAt <= now ||
    ticket.expiresAt > now + runtimeLeaseMs(ticket.mode) ||
    !Number.isFinite(ticket.issuedAt) ||
    (ticket.activatedAt !== undefined &&
      (!Number.isFinite(ticket.activatedAt) || ticket.activatedAt > now))
  )
    return c.json({ error: 'invalid_ticket' }, 401);
  const row = await c.env.DB.prepare('SELECT sessions_valid_after FROM users WHERE id = ?')
    .bind(ticket.uid)
    .first<{ sessions_valid_after: number | null }>();
  if (!row || (row.sessions_valid_after && ticket.issuedAt <= row.sessions_valid_after))
    return c.json({ error: 'session_revoked' }, 401);
  const id = c.env.APP_RUNTIME!.idFromName(ticket.uid);
  return c.env.APP_RUNTIME!.get(id).fetch(
    new Request('https://runtime.internal/connect', {
      headers: {
        Upgrade: 'websocket',
        'X-Runtime-Metadata': JSON.stringify({
          appId,
          ...(ticket.mode ? { mode: ticket.mode } : {}),
          sessionId: ticket.sessionId,
          label: ticket.label,
          ...(ticket.client ? { client: ticket.client } : {}),
          tools: ticket.tools,
          issuedAt: ticket.issuedAt,
          ...(ticket.activatedAt === undefined ? {} : { activatedAt: ticket.activatedAt }),
          ticketExpiresAt: ticket.exp * 1000,
          expiresAt: ticket.expiresAt,
        }).replace(
          /[^\u0020-\u007e]/g,
          (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
        ),
      },
    }),
  );
});

for (const operation of ['apps', 'tools', 'call', 'control'] as const) {
  const handler = async (c: import('hono').Context<{ Bindings: Env }>) => {
    const user = await requireConsoleUser(c);
    if (c.env.RUNTIME_RATE && !(await c.env.RUNTIME_RATE.limit({ key: user.id })).success)
      return c.json({ error: 'runtime_request_rate_limit' }, 429);
    // An account-wide logout invalidates old phone activations too, even if a
    // different console session was minted afterwards. Only metadata is read.
    const row = await c.env.DB.prepare('SELECT sessions_valid_after FROM users WHERE id = ?')
      .bind(user.id)
      .first<{ sessions_valid_after: number | null }>();
    if (!row) return c.json({ error: 'account_not_found' }, 401);
    const headers = new Headers({ 'X-Runtime-Valid-After': String(row.sessions_valid_after ?? 0) });
    let body: string | undefined;
    if (operation !== 'apps' && c.req.method !== 'GET') {
      body = await c.req.text();
      if (new TextEncoder().encode(body).length > RUNTIME_LIMITS.maxFrameBytes)
        return c.json({ error: 'request_too_large', outcome: 'not_executed' }, 413);
      headers.set('Content-Type', 'application/json');
    }
    const id = c.env.APP_RUNTIME!.idFromName(user.id);
    const response = await c.env.APP_RUNTIME!.get(id).fetch(
      new Request(`https://runtime.internal/${operation}`, {
        method: c.req.method,
        headers,
        ...(body === undefined ? {} : { body }),
      }),
    );
    // A tool can run for ten seconds. Recheck before releasing any successful
    // app content so logout/account deletion during that wait fails closed.
    if (operation === 'call' && response.ok) {
      try {
        await requireConsoleUser(c);
      } catch {
        return c.json(
          { error: 'session_revoked_during_call_check_state', outcome: 'unknown' },
          401,
        );
      }
    }
    return response;
  };
  if (operation === 'apps' || operation === 'control')
    runtimeRoutes.get(`/runtime/${operation}`, handler);
  if (operation !== 'apps')
    runtimeRoutes.post(
      `/runtime/${operation}`,
      bodyLimit({ maxSize: RUNTIME_LIMITS.maxFrameBytes }),
      handler,
    );
}
