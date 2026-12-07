/**
 * Native companion API (#616).
 *
 * Device side (`ndev_` bearer only): /native/me, per-app location grants,
 * point upload, disconnect. App side: an app reads its own users' points and
 * the companion status with a session delivered to that app (`aud` = app id).
 * Console, cross-store and other-app sessions are refused: location reaches an
 * app only through that app.
 */
import { type Context, Hono } from 'hono';
import { deleteAccount } from '../lib/account-deletion.js';
import { FAS_APP_ROWS } from '../lib/apps.js';
import {
  HttpError,
  isAdminLogin,
  isAdminUserId,
  requireConsoleUser,
  requireUser,
} from '../lib/auth.js';
import {
  NATIVE_APP_JOIN,
  NATIVE_RETENTION_MS,
  nativeBody,
  nativeCatalog,
  nativeDevice,
  nativeGrants,
  nativeHash,
  nativePairCode,
  nativePoints,
  nativeRandom,
} from '../lib/native-companion.js';
import { d1UsageStore, dayKey } from '../lib/proxy-rate-limit.js';
import type { Env } from '../types.js';

export const nativeRoutes = new Hono<{ Bindings: Env }>();

// A 15 s upload cadence around the clock is 5,760 batches a day.
const UPLOADS_PER_DEVICE_PER_DAY = 6_000;
// QR pairing (#845): a code lives 5 minutes; a few a day is plenty for one person.
const PAIR_CODE_MS = 5 * 60_000;
const PAIR_CODES_PER_USER_PER_DAY = 20;

nativeRoutes.use('/native/*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const appRow = (db: D1Database, appId: string) =>
  db
    .prepare(
      "SELECT owner_id FROM apps WHERE id = ? AND owner_id IS NOT NULL AND (store IS NULL OR store = 'apps')",
    )
    .bind(appId)
    .first<{ owner_id: string }>();

nativeRoutes.get('/native/me', async (c) => {
  const device = await nativeDevice(c);
  // The device owner's own profile only (#829): read-only, nothing new stored. Roles as computeRoles
  // derives them, without its sign-in write: creator and admin by GitHub login only for GitHub accounts.
  const [users, owned] = (await c.env.DB.batch([
    c.env.DB.prepare(
      'SELECT id, github_login, display_name, avatar_url, email, provider FROM users WHERE id = ?',
    ).bind(device.user_id),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM apps WHERE owner_id = ? AND ${FAS_APP_ROWS}`).bind(
      device.user_id,
    ),
  ])) as [
    D1Result<{
      id: string;
      github_login: string;
      display_name: string | null;
      avatar_url: string | null;
      email: string | null;
      provider: string | null;
    }>,
    D1Result<{ n: number }>,
  ];
  const user = users.results?.[0];
  if (!user) throw new HttpError(401, 'Account no longer exists.');
  const provider = user.provider ?? 'github';
  const github = provider === 'github';
  const appCount = github ? (owned.results?.[0]?.n ?? 0) : 0;
  const roles = ['user'];
  if (appCount > 0) roles.push('creator');
  if ((github && isAdminLogin(user.github_login, c.env)) || isAdminUserId(user.id, c.env)) {
    roles.push('admin');
  }
  const grants = await nativeGrants(c.env.DB, device.id);
  const apps = [];
  for (const a of await nativeCatalog()) {
    if (await appRow(c.env.DB, a.id)) {
      apps.push({ ...a, grant: grants.find((g) => g.app_id === a.id) ?? null });
    }
  }
  return c.json({
    user: {
      id: user.id,
      name: user.display_name || user.github_login,
      login: github ? user.github_login : null,
      provider,
      avatarUrl: user.avatar_url,
      email: user.email,
      roles,
      appCount,
    },
    device: {
      id: device.id,
      label: device.label,
      createdAt: device.created_at,
      expiresAt: device.expires_at,
    },
    apps,
  });
});

nativeRoutes.put('/native/apps/:appId/location', async (c) => {
  const device = await nativeDevice(c);
  const appId = c.req.param('appId');
  const definition = (await nativeCatalog()).find((a) => a.id === appId);
  if (!definition) throw new HttpError(404, 'This app has no reviewed native location capability.');
  const body = await nativeBody(c);
  if (body.enabled !== true || body.version !== definition.version) {
    throw new HttpError(400, 'Review the current location disclosure before enabling.');
  }
  const app = await appRow(c.env.DB, appId);
  if (!app) throw new HttpError(404, 'App no longer exists.');
  const current = (await nativeGrants(c.env.DB, device.id)).find((g) => g.app_id === appId);
  if (current) return c.json({ grant: current });
  // Replace an obsolete grant; the cascade removes its points. A new consent
  // never adopts points queued under the old one.
  const id = nativeRandom();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM native_grants WHERE device_id = ? AND app_id = ?').bind(
      device.id,
      appId,
    ),
    c.env.DB.prepare(
      `INSERT INTO native_grants (id, device_id, app_id, publisher_id, capability, contract_version, consent_at)
       SELECT ?, ?, id, owner_id, 'location.background', ?, ? FROM apps WHERE id = ? AND owner_id = ?`,
    ).bind(id, device.id, definition.version, Date.now(), appId, app.owner_id),
  ]);
  const grant = (await nativeGrants(c.env.DB, device.id)).find((g) => g.id === id);
  if (!grant) throw new HttpError(409, 'App changed. Review its disclosure again.');
  return c.json({ grant });
});

nativeRoutes.delete('/native/apps/:appId/location', async (c) => {
  const device = await nativeDevice(c);
  await c.env.DB.prepare('DELETE FROM native_grants WHERE device_id = ? AND app_id = ?')
    .bind(device.id, c.req.param('appId'))
    .run();
  return c.json({ revoked: true });
});

nativeRoutes.delete('/native/device', async (c) => {
  const device = await nativeDevice(c);
  await c.env.DB.prepare('DELETE FROM native_devices WHERE id = ?').bind(device.id).run();
  return c.json({ disconnected: true });
});

/**
 * Delete the device owner's whole account (#946), with the same semantics as
 * `DELETE /v1/auth/me`. The device credential is enough, so it works for every
 * sign-in provider, including ones the web console cannot sign in with.
 */
nativeRoutes.delete('/native/me', async (c) => {
  const device = await nativeDevice(c);
  await deleteAccount(c.env, device.user_id);
  return c.json({ ok: true });
});

/**
 * A pairing code for a phone to scan (#845), from the console (a first-party
 * session) or from one of the user's devices (the desktop app). The phone
 * redeems it at `POST /native/auth/code`. Only its hash is stored, with who
 * made it, from where, and later the device it paired.
 */
nativeRoutes.post('/native/pair-codes', async (c) => {
  let userId: string;
  let createdBy: string;
  if (c.req.header('Authorization')?.startsWith('Bearer ndev_')) {
    const device = await nativeDevice(c);
    userId = device.user_id;
    createdBy = `ndev:${device.id}`;
  } else {
    userId = (await requireConsoleUser(c)).id;
    createdBy = 'console';
  }
  const now = Date.now();
  const allowed = await d1UsageStore(c.env.DB).bumpIfBelow!(
    `nativeqr:${userId}`,
    dayKey(now),
    1,
    PAIR_CODES_PER_USER_PER_DAY,
  );
  if (!allowed) throw new HttpError(429, 'Too many pairing codes today. Try again tomorrow.');
  const code = nativePairCode();
  await c.env.DB.prepare(
    'INSERT INTO native_pair_codes (code_hash, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(await nativeHash(code), userId, createdBy, now, now + PAIR_CODE_MS)
    .run();
  return c.json({
    code: code.match(/.{4}/g)!.join('-'),
    url: `freeappstore://native/pair?code=${code}`,
    expiresAt: now + PAIR_CODE_MS,
  });
});

/**
 * The signed-in user's paired devices (#833): phones and computers, with the
 * version each last reported. `pairedBy` is null for the browser flow, else
 * `console` or the label of the device that showed the code (#845).
 */
nativeRoutes.get('/native/devices', async (c) => {
  const user = await requireConsoleUser(c);
  const rows = await c.env.DB.prepare(
    `SELECT d.id, d.label, d.client, d.app_version AS version, d.created_at AS createdAt,
       d.last_seen_at AS lastSeenAt, d.expires_at AS expiresAt, p.created_by AS createdBy, s.label AS byLabel
     FROM native_devices d
     LEFT JOIN native_pair_codes p ON p.device_id = d.id
     LEFT JOIN native_devices s ON p.created_by = 'ndev:' || s.id
     WHERE d.user_id = ? AND d.expires_at > ?
     ORDER BY COALESCE(d.last_seen_at, d.created_at) DESC`,
  )
    .bind(user.id, Date.now())
    .all<{ createdBy: string | null; byLabel: string | null }>();
  return c.json({
    devices: (rows.results ?? []).map(({ createdBy, byLabel, ...d }) => ({
      ...d,
      pairedBy: createdBy === 'console' ? createdBy : createdBy && (byLabel ?? 'a removed device'),
    })),
  });
});

/** Revoke one of the signed-in user's devices: its grants and points go with it. */
nativeRoutes.delete('/native/devices/:id', async (c) => {
  const user = await requireConsoleUser(c);
  const result = await c.env.DB.prepare('DELETE FROM native_devices WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .run();
  if (!result.meta.changes) throw new HttpError(404, 'Device not found.');
  return c.json({ revoked: true });
});

nativeRoutes.post('/native/locations', async (c) => {
  const device = await nativeDevice(c);
  const now = Date.now();
  const allowed = await d1UsageStore(c.env.DB).bumpIfBelow!(
    `nativeup:${device.id}`,
    dayKey(now),
    1,
    UPLOADS_PER_DEVICE_PER_DAY,
  );
  if (!allowed) throw new HttpError(429, 'Upload limit reached. Retry later.');
  const points = nativePoints((await nativeBody(c, 80_000)).points, now);
  const grants = await nativeGrants(c.env.DB, device.id);
  const statements: D1PreparedStatement[] = [];
  for (const point of points) {
    for (const grant of grants) {
      if (!point.grants.includes(grant.id) || point.at < grant.consent_at) continue;
      // Recheck consent and owner AT THE WRITE, including a revocation racing this request.
      statements.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO native_locations (grant_id, point_id, recorded_at, latitude, longitude, accuracy)
           SELECT g.id, ?, ?, ?, ?, ? FROM native_grants g ${NATIVE_APP_JOIN}
           JOIN native_devices d ON d.id = g.device_id
           WHERE g.id = ? AND g.device_id = ? AND g.contract_version = ? AND d.expires_at > ?`,
        ).bind(
          point.id,
          point.at,
          point.lat,
          point.lng,
          point.accuracy,
          grant.id,
          device.id,
          grant.contract_version,
          now,
        ),
      );
    }
  }
  if (statements.length) await c.env.DB.batch(statements);
  // Points for revoked recipients are dropped on purpose, never retried into a later grant.
  return c.json({ acknowledged: points.map((p) => p.id) });
});

/** The signed-in user, only through a session delivered to this very app. */
async function appUser(c: Context<{ Bindings: Env }>) {
  const appId = c.req.param('appId')!;
  const user = await requireUser(c);
  if (user.aud !== appId)
    throw new HttpError(403, 'Read location through the app it was shared with.');
  return { user, appId };
}

nativeRoutes.get('/apps/:appId/native/locations', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const { user, appId } = await appUser(c);
  const definition = (await nativeCatalog()).find((a) => a.id === appId);
  if (!definition) throw new HttpError(404, 'Native location is unavailable for this app.');
  const after = Number(c.req.query('after') ?? '0');
  const afterId = c.req.query('afterId') ?? '';
  if (!Number.isSafeInteger(after) || after < 0 || afterId.length > 160) {
    throw new HttpError(400, 'Invalid location cursor.');
  }
  const now = Date.now();
  // Composite cursor stays stable when several devices record at the same millisecond.
  const rows = await c.env.DB.prepare(
    `SELECT p.point_id AS id, p.grant_id AS grantId, p.recorded_at AS at,
       p.latitude AS lat, p.longitude AS lng, p.accuracy, p.grant_id || ':' || p.point_id AS cursorId
     FROM native_locations p JOIN native_grants g ON g.id = p.grant_id
     JOIN native_devices d ON d.id = g.device_id ${NATIVE_APP_JOIN}
     WHERE g.app_id = ? AND d.user_id = ? AND g.contract_version = ? AND d.expires_at > ? AND p.recorded_at >= ?
       AND (p.recorded_at > ? OR (p.recorded_at = ? AND p.grant_id || ':' || p.point_id > ?))
     ORDER BY p.recorded_at, cursorId LIMIT 500`,
  )
    .bind(appId, user.id, definition.version, now, now - NATIVE_RETENTION_MS, after, after, afterId)
    .all();
  return c.json({ points: rows.results ?? [] });
});

// Lets the app show companion state before any point exists. Exposes no device
// identity. Same predicates as the locations read, so status never says
// enabled while that read would return nothing.
nativeRoutes.get('/apps/:appId/native/status', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const { user, appId } = await appUser(c);
  const definition = (await nativeCatalog()).find((a) => a.id === appId);
  if (!definition) return c.json({ available: false, enabled: false, lastPointAt: null });
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `SELECT COUNT(DISTINCT g.id) AS grants, MAX(p.recorded_at) AS lastPointAt
     FROM native_grants g JOIN native_devices d ON d.id = g.device_id ${NATIVE_APP_JOIN}
     LEFT JOIN native_locations p ON p.grant_id = g.id AND p.recorded_at >= ?
     WHERE g.app_id = ? AND d.user_id = ? AND g.contract_version = ? AND d.expires_at > ?`,
  )
    .bind(now - NATIVE_RETENTION_MS, appId, user.id, definition.version, now)
    .first<{ grants: number; lastPointAt: number | null }>();
  return c.json({
    available: true,
    enabled: (row?.grants ?? 0) > 0,
    lastPointAt: row?.lastPointAt ?? null,
  });
});
