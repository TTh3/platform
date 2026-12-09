// Isolated benchmark identity boundary. NEVER the production backend entry.
// All runtime handlers, signature checks, D1 auth reads and relay code are real.
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HttpError, requireConsoleUser } from '../../packages/backend/src/lib/auth.js';
import {
  deliverSession,
  exchangeAuthCode,
} from '../../packages/backend/src/lib/deliver-session.js';
import { signSession, timingSafeEqual } from '../../packages/backend/src/lib/session.js';
import { runtimeRoutes } from '../../packages/backend/src/routes/runtime.js';
import type { Env } from '../../packages/backend/src/types.js';

export { RuntimeAdmissions } from '../../packages/backend/src/do/runtime-admissions.js';
export { RuntimeRelay } from '../../packages/backend/src/do/runtime-relay.js';

type CanaryEnv = Env & { BENCH_SECRET: string; MCP_ORIGIN: string; BENCH_LOCAL?: string };
const APP_ORIGIN = 'https://e2e.freeappstore.online';
function isLocalFixture(origin: string, requestUrl: string): boolean {
  const request = new URL(requestUrl);
  return (
    request.protocol === 'http:' && request.hostname === '127.0.0.1' && origin === request.origin
  );
}
const app = new Hono<{ Bindings: CanaryEnv }>();
app.use(
  '*',
  cors({
    origin: (origin, c) =>
      origin === APP_ORIGIN || (c.env.BENCH_LOCAL === '1' && isLocalFixture(origin, c.req.url))
        ? origin
        : null,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
  }),
);
app.onError((error, c) =>
  error instanceof HttpError
    ? c.json({ error: error.message }, error.status as 401)
    : c.json({ error: 'canary_internal_error' }, 500),
);
app.get('/health', (c) => c.json({ ok: true }));
app.get('/v1/auth/me', async (c) => c.json(await requireConsoleUser(c)));
app.post('/v1/auth/session/exchange', async (c) => {
  const body = await c.req.json<{ code: string; code_verifier: string }>();
  const session = await exchangeAuthCode(c.env, body.code, body.code_verifier);
  return session ? c.json({ fas_session: session }) : c.json({ error: 'invalid_code' }, 400);
});
// Replaces only external provider login, after the real MCP PKCE flow has begun.
// The random per-run secret and separate D1 prevent any production-account access.
app.post('/canary/login', async (c) => {
  if (!timingSafeEqual(c.req.header('Authorization') ?? '', `Bearer ${c.env.BENCH_SECRET}`))
    return c.json({ error: 'unauthorized' }, 401);
  const body = await c.req.json<{ return_to: string; code_challenge: string }>();
  const target = new URL(body.return_to);
  if (
    target.origin !== c.env.MCP_ORIGIN ||
    target.pathname !== '/callback' ||
    !/^[A-Za-z0-9_-]{43}$/.test(body.code_challenge)
  )
    return c.json({ error: 'invalid_flow' }, 400);
  const session = await signSession('gh:963', c.env.SESSION_SIGNING_KEY, { aud: 'console' });
  const delivery = await deliverSession(
    c.env,
    {
      appId: 'mcp',
      returnTo: target.toString(),
      responseMode: 'code',
      codeChallenge: body.code_challenge,
    },
    session,
  );
  return c.json(delivery);
});
app.route('/v1', runtimeRoutes);
export default {
  fetch(request: Request, env: CanaryEnv, ctx: ExecutionContext): Promise<Response> | Response {
    // Local workerd uses HTTP/WS, so its routed browser fixture must use HTTP too.
    // Adapt only this isolated fixture's exact WebSocket request. The production
    // runtime origin check remains unchanged and this entry is never deployed as
    // the production backend. Remote canary runs do not enable BENCH_LOCAL.
    if (
      env.BENCH_LOCAL === '1' &&
      isLocalFixture(request.headers.get('Origin') ?? '', request.url) &&
      request.headers.get('Upgrade')?.toLowerCase() === 'websocket' &&
      new URL(request.url).pathname === '/v1/apps/e2e/runtime'
    ) {
      const headers = new Headers(request.headers);
      headers.set('Origin', APP_ORIGIN);
      request = new Request(request, { headers });
    }
    return app.fetch(request, env, ctx);
  },
};
