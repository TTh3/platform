import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { appExists } from '../lib/apps.js';
import { requireAppUser } from '../lib/auth.js';
import { LIVE_LIMITS, LIVE_TOPIC_RE, type LiveTicket } from '../lib/live.js';
import { signPayload, verifyPayload } from '../lib/session.js';
import type { Env } from '../types.js';

export const liveRoutes = new Hono<{ Bindings: Env }>();

liveRoutes.post(
  '/apps/:appId/live/:topic/ticket',
  bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'invalid_options' }, 413) }),
  async (c) => {
    const { appId, topic } = c.req.param();
    const user = await requireAppUser(c, appId);
    // New live channels require the session delivered to this exact app. Neither
    // app ownership nor a console credential opens another account's channel.
    if (user.aud !== appId) return c.json({ error: 'wrong_audience' }, 403);
    if (!LIVE_TOPIC_RE.test(topic)) return c.json({ error: 'invalid_topic' }, 400);
    if (!(await appExists(c.env, appId))) return c.json({ error: 'unknown_app' }, 404);
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > 1024)
      return c.json({ error: 'invalid_options' }, 400);
    let body: unknown = {};
    try {
      if (text) body = JSON.parse(text);
    } catch {
      return c.json({ error: 'invalid_options' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return c.json({ error: 'invalid_options' }, 400);
    const options = body as Record<string, unknown>;
    if (
      Object.keys(options).some((key) => key !== 'label') ||
      (options.label !== undefined &&
        (typeof options.label !== 'string' || options.label.length > 64))
    )
      return c.json({ error: 'invalid_options' }, 400);
    const now = Date.now();
    const ticket = await signPayload<LiveTicket>(
      {
        typ: 'live',
        appId,
        uid: user.id,
        topic,
        label: typeof options.label === 'string' ? options.label.trim() : '',
        exp: Math.floor(now / 1000) + LIVE_LIMITS.ticketSeconds,
        leaseUntil: now + LIVE_LIMITS.leaseMs,
      },
      c.env.SESSION_SIGNING_KEY,
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ ticket, expiresInSeconds: LIVE_LIMITS.ticketSeconds });
  },
);

liveRoutes.get('/apps/:appId/live/:topic', async (c) => {
  const { appId, topic } = c.req.param();
  if (!LIVE_TOPIC_RE.test(topic)) return c.json({ error: 'invalid_topic' }, 400);
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket')
    return c.json({ error: 'expected_websocket' }, 400);
  const encoded = c.req.query('ticket');
  const t = encoded ? await verifyPayload<LiveTicket>(encoded, c.env.SESSION_SIGNING_KEY) : null;
  const now = Date.now();
  if (
    t?.typ !== 'live' ||
    t.appId !== appId ||
    t.topic !== topic ||
    typeof t.uid !== 'string' ||
    !t.uid ||
    typeof t.label !== 'string' ||
    t.label.length > 64 ||
    !Number.isFinite(t.exp) ||
    t.exp * 1000 <= now ||
    !Number.isFinite(t.leaseUntil) ||
    t.leaseUntil <= now ||
    t.leaseUntil > now + LIVE_LIMITS.leaseMs
  )
    return c.json({ error: 'invalid_ticket' }, 401);
  // JSON tuple prevents delimiter collisions; no client-supplied account id is
  // read. There is one bounded relay per account/app, not one public room/user.
  const id = c.env.ACCOUNT_LIVE.idFromName(JSON.stringify([appId, t.uid]));
  const url = new URL('https://account-live.internal/connect');
  url.searchParams.set('topic', topic);
  url.searchParams.set('label', t.label);
  url.searchParams.set('expiresAt', String(t.leaseUntil));
  // Construct a clean request: session/ticket/cookies never reach the DO.
  return c.env.ACCOUNT_LIVE.get(id).fetch(new Request(url, { headers: { Upgrade: 'websocket' } }));
});
