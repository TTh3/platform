#!/usr/bin/env node
// Normal, cookie-bound reviewer authentication and documented native code pairing.
// Read ops-secret-management and ~/dev/ops/AGENTS.md before use. Supply the existing
// GOOGLE_REVIEW_PASSWORD only through stdin; never arguments, files or tool output.
// No app data, permissions or native credentials are injected by this consumer.
import { spawnSync } from 'node:child_process';

const API = 'https://api.freeappstore.online';
const RETURN = 'https://freeappstore.online/app/settings';
const USER = 'review:google';
let stage = 'input';
let clipboardWritten = false;
const guestClipboard = process.argv.includes('--emulator-clipboard');
const copy = (value) => {
  const result = spawnSync('/usr/bin/pbcopy', { input: value, stdio: ['pipe', 'ignore', 'ignore'] });
  if (result.status !== 0) throw new Error('Clipboard consumer failed');
  if (guestClipboard) {
    const guest = spawnSync('python3', [new URL('./emulator-clipboard.py', import.meta.url).pathname],
      { input: value, stdio: ['pipe', 'ignore', 'ignore'] });
    if (guest.status !== 0) throw new Error('Guest clipboard consumer failed');
  }
};
const request = (path, options = {}) => fetch(new URL(path, API), {
  ...options, redirect: 'manual', signal: AbortSignal.timeout(15_000),
});
const requireStatus = (response, status) => {
  if (response.status !== status) throw new Error(`HTTP ${response.status}`);
};

try {
  if (process.argv[2] !== '--copy-code' || process.argv.length !== (guestClipboard ? 4 : 3) ||
      (guestClipboard && process.argv[3] !== '--emulator-clipboard') || process.stdin.isTTY)
    throw new Error('Requires --copy-code and the existing reviewer password on stdin');
  // Agent command pipes may be nonblocking; wait for the consumer stream to end.
  process.stdin.setEncoding('utf8');
  let password = '';
  for await (const chunk of process.stdin) password += chunk;
  password = password.trim();
  if (password.length < 32 || password.length > 128) throw new Error('Invalid credential input length');

  stage = 'reviewer start';
  const start = await request(`/v1/auth/reviewer/start?${new URLSearchParams({ app_id: 'console', return_to: RETURN })}`);
  requireStatus(start, 200);
  const setCookies = start.headers.getSetCookie();
  if (setCookies.length !== 1 || !setCookies[0].startsWith('__Host-fas_oauth_') ||
      !/;\s*Secure(?:;|$)/i.test(setCookies[0]) || !/;\s*HttpOnly(?:;|$)/i.test(setCookies[0]) ||
      !/;\s*Path=\/(?:;|$)/i.test(setCookies[0]) || /;\s*Domain=/i.test(setCookies[0]))
    throw new Error('Unexpected flow-cookie attributes');
  const cookie = setCookies[0].split(';')[0];
  const state = (await start.text()).match(/name="state"\s+value="([^"]+)"/)?.[1];
  if (!state) throw new Error('Expected reviewer form state');

  stage = 'reviewer login';
  const login = await request('/v1/auth/reviewer/login', {
    method: 'POST',
    headers: { Origin: API, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state, username: 'google-review', password }),
  });
  password = '';
  requireStatus(login, 302);
  const destination = new URL(login.headers.get('location') ?? '', API);
  if (destination.origin !== new URL(RETURN).origin || destination.pathname !== '/app/settings')
    throw new Error('Unexpected session destination');
  const token = new URLSearchParams(destination.hash.slice(1)).get('fas_session');
  if (!token) throw new Error('Expected ordinary session delivery');
  const headers = { Authorization: `Bearer ${token}` };

  stage = 'identity verification';
  const meResponse = await request('/v1/auth/me', { headers });
  requireStatus(meResponse, 200);
  const me = await meResponse.json();
  if (me.id !== USER || me.aud !== 'console' || !Array.isArray(me.roles) ||
      me.roles.length !== 1 || me.roles[0] !== 'user')
    throw new Error('Expected dedicated ordinary review identity only');

  stage = 'existing review devices';
  const beforeResponse = await request('/v1/native/devices', { headers });
  requireStatus(beforeResponse, 200);
  const before = new Set((await beforeResponse.json()).devices.map((device) => device.id));

  stage = 'native pairing code';
  const pairResponse = await request('/v1/native/pair-codes', { method: 'POST', headers });
  requireStatus(pairResponse, 200);
  const pair = await pairResponse.json();
  if (!/^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3}$/.test(pair.code) ||
      !Number.isSafeInteger(pair.expiresAt) || pair.expiresAt < Date.now() + 120_000)
    throw new Error('Unexpected code response');
  clipboardWritten = true;
  copy(pair.code);
  pair.code = '';
  pair.url = '';
  process.stdout.write(JSON.stringify({ authenticatedUser: USER, roles: ['user'], pairingCodeInClipboard: true,
    ...(guestClipboard ? { verifiedEmulatorClipboard: true } : {}),
    clipboardClearWithinSeconds: 90, codeExpiresAt: pair.expiresAt }) + '\n');

  stage = 'native approval readback';
  const until = Date.now() + 90_000;
  let paired = null;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const devices = await request('/v1/native/devices', { headers });
    requireStatus(devices, 200);
    paired = (await devices.json()).devices.find((device) => !before.has(device.id) && device.client === 'android');
    if (paired) break;
  }
  copy('');
  clipboardWritten = false;
  process.stdout.write(JSON.stringify({ newAndroidDeviceVerified: Boolean(paired),
    ...(paired ? { version: paired.version } : {}), clipboardCleared: true }) + '\n');
  if (!paired) process.exitCode = 1;
} catch (error) {
  if (clipboardWritten) { try { copy(''); } catch {} }
  // Do not print network errors, response bodies, URLs with fragments, or values.
  const safe = error instanceof Error && /^HTTP \d+$/.test(error.message) ? error.message : 'request or validation failed';
  process.stderr.write(`Reviewer pairing failed at ${stage}: ${safe}. No credential values were logged.\n`);
  process.exitCode = 1;
}
