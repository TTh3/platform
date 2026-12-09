import { APP_ID_RE, FAS_APP_ROWS } from './apps.js';
import { HttpError } from './auth.js';
import { CONNECTED_PROVIDERS } from './connected-provider.js';
import { HOST_TO_PROVIDER } from './proxy-allowlist.js';

export interface KeyApp {
  id: string;
  owner_id: string | null;
}

export async function keyApp(db: D1Database, appId: string): Promise<KeyApp> {
  if (!APP_ID_RE.test(appId)) throw new HttpError(400, 'invalid_app');
  const app = await db
    .prepare(`SELECT id, owner_id FROM apps WHERE id = ? AND ${FAS_APP_ROWS}`)
    .bind(appId)
    .first<KeyApp>();
  if (!app) throw new HttpError(404, 'app_not_found');
  return app;
}

export function rawKeyProvider(provider: string): boolean {
  return Object.values(HOST_TO_PROVIDER).includes(provider) && !CONNECTED_PROVIDERS[provider];
}

/** A grant authorizes only this user's own key. Ownership never selects the owner's key for others. */
export async function keyPermission(db: D1Database, userId: string, provider: string, app: KeyApp) {
  if (app.owner_id === userId) return { granted: true, grantSource: 'owner' as const };
  const grant = await db
    .prepare('SELECT 1 FROM user_key_grants WHERE user_id = ? AND provider = ? AND app_id = ?')
    .bind(userId, provider, app.id)
    .first();
  return { granted: !!grant, grantSource: grant ? ('grant' as const) : ('none' as const) };
}
