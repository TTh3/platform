import { Apple } from 'arctic';
import type { Env } from '../types.js';

/**
 * Apple Sign In needs all four values (Services ID, team, key id, .p8 key).
 * Until they are provisioned the Apple routes answer 503 and no UI offers it.
 */
export function appleConfigured(env: Env): boolean {
  return Boolean(
    env.APPLE_CLIENT_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY,
  );
}

/** The Apple client, or null while Apple Sign In is not configured. */
export function appleClient(env: Env, redirectUri: string): Apple | null {
  const { APPLE_CLIENT_ID, APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY } = env;
  if (!APPLE_CLIENT_ID || !APPLE_TEAM_ID || !APPLE_KEY_ID || !APPLE_PRIVATE_KEY) return null;
  const privateKey = Uint8Array.from(atob(APPLE_PRIVATE_KEY), (ch) => ch.charCodeAt(0));
  return new Apple(APPLE_CLIENT_ID, APPLE_TEAM_ID, APPLE_KEY_ID, privateKey, redirectUri);
}
