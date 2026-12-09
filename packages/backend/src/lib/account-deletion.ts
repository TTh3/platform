import { cleanupHumanReadings } from '../routes/human-readings.js';
import type { Env } from '../types.js';
import { revokeAppleTokens } from './apple-revoke.js';

/**
 * Delete an account and its personal data across the platform: API keys, KV,
 * friendships, app roles, owned documents, logs, push subscriptions and reminder
 * schedules, native devices, then the user row itself. One D1 batch (transactional).
 * Shared by `DELETE /v1/auth/me` (console session) and `DELETE /v1/native/me`
 * (device credential), so both have the same semantics.
 *
 * Deleting the row is what revokes every outstanding session: requireUser
 * refuses a FAS-native uid with no row.
 *
 * Deliberately NOT deleted: apps the user owns (provisioned resources with their
 * own deprovision flow, including their app_secrets, which are keyed by app) and
 * app-shared counters.
 */
export async function deleteAccount(env: Env, userId: string): Promise<void> {
  const db = env.DB;
  // A human voice and its attribution are personal data. Remove the recordings
  // before the account row, retaining their records for retry if storage fails.
  await cleanupHumanReadings(env, { userId });
  // Apple requires revoking its tokens on deletion (#952). Best effort and a
  // no-op unless this is an Apple user; it runs before the token row is deleted.
  await revokeAppleTokens(env, userId);
  await db.batch([
    db.prepare('DELETE FROM apple_refresh_tokens WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_key_grants WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM user_api_keys WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM app_oauth_grants WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM oauth_connect_states WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM kv WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM friendships WHERE user_a = ? OR user_b = ?').bind(userId, userId),
    db.prepare('DELETE FROM app_roles WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM documents WHERE owner_id = ?').bind(userId),
    db.prepare('DELETE FROM app_logs WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM proxy_receipt_gaps WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM push_schedules WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM app_votes WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM content_reports WHERE reporter_id = ?').bind(userId),
    db.prepare('DELETE FROM idea_builders WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM agent_sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM complimentary_grants WHERE user_id = ?').bind(userId),
    // Cascades to the device's grants and points. A pairing and a pairing code
    // hold the user id too, and no foreign key removes them.
    db.prepare('DELETE FROM native_devices WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM native_pairings WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM native_pair_codes WHERE user_id = ?').bind(userId),
    // Community generation (#728): accepted artifacts stay public for everyone,
    // without the contributor; quarantined objects expire by R2 lifecycle.
    db.prepare('UPDATE generation_artifacts SET user_id = NULL WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM generation_submissions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM generation_leases WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM generation_events WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);
  // Catch a submission that authenticated before deletion and committed after
  // the first cleanup. New inserts require the account row, which is now gone.
  await cleanupHumanReadings(env, { userId });
}
