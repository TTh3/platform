// Real native model regression, executed only on GitHub Actions (#940).
import assert from 'node:assert/strict';
import { loadOfflineTts, speakOffline } from '../dist/main/offline-tts.js';
import { packageById } from '../dist/main/voices.js';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Run native inference on GitHub Actions');
const pkg = packageById('kokoro@v1.0');
const tts = loadOfflineTts(pkg, process.argv[2], 'en', 2);
const sid = pkg.voices.indexOf('af_heart');
for (const text of [
  'bookshop',
  'atm',
  'chopsticks',
  'vegetables',
  'parents',
  'congratulations',
  'BOOKSHOP',
  'Congratulations!',
  'grandma',
]) {
  const { samples, sampleRate } = speakOffline(tts, text, sid, 1);
  assert.equal(sampleRate, 24_000);
  assert(samples.length > 2400, `${text}: speech too short`);
  let energy = 0;
  for (const sample of samples) {
    assert(Number.isFinite(sample), `${text}: non-finite audio`);
    energy += sample * sample;
  }
  const rms = Math.sqrt(energy / samples.length);
  assert(rms > 0.001, `${text}: silent speech`);
  console.log(JSON.stringify({ text, seconds: samples.length / sampleRate, rms }));
}
assert.throws(() => speakOffline(tts, 'qzxqzxqzxqzx', sid, 1), /could not pronounce/);
assert(speakOffline(tts, 'hello', sid, 1).samples.length > 0, 'model survives genuine OOV');
