import type { Env } from '../types.js';
import { appleConfigured } from './auth-providers.js';
import { openSecret, sealSecret } from './encryption.js';

const APPLE_AUDIENCE = 'https://appleid.apple.com';
const REVOKE_URL = `${APPLE_AUDIENCE}/auth/revoke`;

interface TokenRow {
  key_ciphertext: ArrayBuffer;
  dek_wrapped: ArrayBuffer;
  iv: ArrayBuffer;
}

/**
 * Keep the user's Apple refresh token sealed at rest so it can be revoked on
 * account deletion. No-op without a refresh token or without APP_SECRET_KEK; a
 * failure is logged and never fails the sign-in.
 */
export async function saveAppleRefreshToken(
  env: Env,
  userId: string,
  refreshToken: string | null,
): Promise<void> {
  if (!refreshToken || !env.APP_SECRET_KEK) return;
  try {
    const sealed = await sealSecret(refreshToken, env.APP_SECRET_KEK);
    await env.DB.prepare(
      `INSERT INTO apple_refresh_tokens (user_id, key_ciphertext, dek_wrapped, iv, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         key_ciphertext = excluded.key_ciphertext,
         dek_wrapped = excluded.dek_wrapped,
         iv = excluded.iv,
         created_at = excluded.created_at`,
    )
      .bind(userId, sealed.keyCiphertext, sealed.dekWrapped, sealed.iv, Date.now())
      .run();
  } catch (err) {
    console.error('Could not store the Apple refresh token', err);
  }
}

function base64Url(input: Uint8Array | string): string {
  const raw = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  for (const b of raw) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The ES256 client-secret JWT Apple's token endpoints take (valid 5 minutes). */
async function appleClientSecret(env: Env): Promise<string> {
  const der = Uint8Array.from(atob(env.APPLE_PRIVATE_KEY ?? ''), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: env.APPLE_KEY_ID }));
  const claims = base64Url(
    JSON.stringify({
      iss: env.APPLE_TEAM_ID,
      iat: now,
      exp: now + 300,
      aud: APPLE_AUDIENCE,
      sub: env.APPLE_CLIENT_ID,
    }),
  );
  const signingInput = `${header}.${claims}`;
  // WebCrypto returns the raw r||s signature, which is the JWS ES256 form.
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      new TextEncoder().encode(signingInput),
    ),
  );
  return `${signingInput}.${base64Url(sig)}`;
}

/**
 * Revoke the user's Apple tokens (App Store guideline 5.1.1(v)). Best effort: it
 * never throws, so a failure cannot block deletion; it is logged instead. A no-op
 * when Apple isn't configured or no refresh token is stored (non-Apple user).
 */
export async function revokeAppleTokens(env: Env, userId: string): Promise<void> {
  if (!appleConfigured(env) || !env.APP_SECRET_KEK) return;
  try {
    const row = await env.DB.prepare(
      'SELECT key_ciphertext, dek_wrapped, iv FROM apple_refresh_tokens WHERE user_id = ?',
    )
      .bind(userId)
      .first<TokenRow>();
    if (!row) return;
    const token = await openSecret(
      {
        keyCiphertext: new Uint8Array(row.key_ciphertext),
        dekWrapped: new Uint8Array(row.dek_wrapped),
        iv: new Uint8Array(row.iv),
      },
      env.APP_SECRET_KEK,
    );
    const res = await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.APPLE_CLIENT_ID ?? '',
        client_secret: await appleClientSecret(env),
        token,
        token_type_hint: 'refresh_token',
      }),
    });
    if (!res.ok) console.error(`Apple token revoke failed for ${userId}: HTTP ${res.status}`);
  } catch (err) {
    console.error(`Apple token revoke failed for ${userId}`, err);
  }
}
