import type { Hono } from 'hono';
import { requireConsoleUser } from '../lib/auth.js';
import { keyApp, keyPermission, rawKeyProvider } from '../lib/user-key-grants.js';
import type { Env } from '../types.js';

/** App tokens cannot create/revoke permissions. Only an explicit first-party action may grant access. */
export function registerUserKeyGrants(routes: Hono<{ Bindings: Env }>) {
  routes.post('/keys/:provider/grants/:appId', async (c) => {
    const user = await requireConsoleUser(c);
    const provider = c.req.param('provider');
    if (!rawKeyProvider(provider)) return c.json({ error: 'unsupported_key_provider' }, 400);
    const app = await keyApp(c.env.DB, c.req.param('appId'));
    const body = await c.req.json().catch(() => null);
    if (body?.confirm !== 'allow_user_key' || Object.keys(body).some((k) => k !== 'confirm'))
      return c.json({ error: 'explicit_key_consent_required' }, 400);
    // INSERT SELECT binds permission to the caller's extant key, including concurrent key deletion.
    const result =
      await c.env.DB.prepare(`INSERT INTO user_key_grants(user_id, provider, app_id, created_at)
      SELECT user_id, provider, ?3, ?4 FROM user_api_keys WHERE user_id = ?1 AND provider = ?2
      ON CONFLICT(user_id, provider, app_id) DO NOTHING`)
        .bind(user.id, provider, app.id, Date.now())
        .run();
    const key = await c.env.DB.prepare(
      'SELECT 1 FROM user_api_keys WHERE user_id = ? AND provider = ?',
    )
      .bind(user.id, provider)
      .first();
    if (!key) return c.json({ error: 'no_key', provider }, 409);
    return c.json({
      ok: true,
      appId: app.id,
      provider,
      created: !!result.meta?.changes,
      ...(await keyPermission(c.env.DB, user.id, provider, app)),
    });
  });
  routes.delete('/keys/:provider/grants/:appId', async (c) => {
    const user = await requireConsoleUser(c);
    const provider = c.req.param('provider');
    if (!rawKeyProvider(provider)) return c.json({ error: 'unsupported_key_provider' }, 400);
    const app = await keyApp(c.env.DB, c.req.param('appId'));
    const result = await c.env.DB.prepare(
      'DELETE FROM user_key_grants WHERE user_id = ? AND provider = ? AND app_id = ?',
    )
      .bind(user.id, provider, app.id)
      .run();
    return c.json({
      ok: true,
      removed: !!result.meta?.changes,
      appId: app.id,
      provider,
      ...(await keyPermission(c.env.DB, user.id, provider, app)),
    });
  });
}
