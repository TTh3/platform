import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AudioBurstCheck, AudioQualityError } from '../dist/main/audio-quality.js';
import { loadOfflineTts } from '../dist/main/offline-tts.js';
import { packageById } from '../dist/main/voices.js';

const PROFILE = 'zh-kokoro-v1-yunxi-v1';
const FRONTEND = 'sherpa-onnx-2.0.3-kokoro-zh-lexicon-fsts';
const CONTENT_TYPE = 'audio/mp4';
const PRODUCTION = 'https://api.freeappstore.online';

async function run() {
  const modelRoot = process.argv[2];
  if (!modelRoot) throw new Error('Pass the installed Kokoro v1.0 model directory.');
  const api = new URL(process.env.FAS_SPEECH_API ?? PRODUCTION);
  const local = api.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(api.hostname);
  if (api.origin !== PRODUCTION && !local) throw new Error('Use the FAS API or a local Worker.');
  const token =
    process.env.FAS_SPEECH_TOKEN ??
    (local
      ? null
      : JSON.parse(await readFile(join(homedir(), '.fas', 'config.json'), 'utf8')).session?.token);
  if (!token) throw new Error(local ? 'Set a local FAS_SPEECH_TOKEN.' : 'Sign in with fas login.');
  const pkg = packageById('kokoro@v1.0');
  const sid = pkg.voices.indexOf('zm_yunxi');
  if (sid < 0) throw new Error('The installed model package has no zm_yunxi voice.');
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  const tts = loadOfflineTts(pkg, modelRoot, true, 2);

  const request = async (path, { headers, ...init }) => {
    const response = await fetch(new URL(`/v1/generation/speech${path}`, api), {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...headers },
      redirect: 'error',
      signal: init.signal ?? AbortSignal.timeout(60_000),
    });
    if (!response.ok)
      throw new Error(`Speech API returned ${response.status}: ${await response.text()}`);
    return response;
  };
  const response = await request('/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId: PROFILE }),
  });
  if (response.status === 204) {
    console.log('No Mandarin shared speech job is available.');
    return;
  }
  const { job } = await response.json();
  const clipPath = `/${encodeURIComponent(job.clipId)}`;
  const report = async (stage, message) => {
    try {
      await request(`${clipPath}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lease-Token': job.leaseToken },
        body: JSON.stringify({ stage, message }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      console.warn(`Clip ${job.clipId}: generation report could not be sent (${error.message}).`);
    }
  };
  if (
    job.profile.id !== PROFILE ||
    job.profile.frontend !== FRONTEND ||
    job.profile.language !== 'zh' ||
    job.profile.model !== pkg.model ||
    job.profile.modelVersion !== pkg.version ||
    job.profile.voice !== pkg.voices[sid] ||
    job.profile.speed !== 1 ||
    job.profile.contentType !== CONTENT_TYPE
  ) {
    await report(
      'failed',
      'Claimed synthesis profile differs from the pilot runner configuration.',
    );
    throw new Error('The claimed profile differs from this runner’s pinned configuration.');
  }

  let dir;
  let stage = 'prepare local export';
  try {
    dir = await mkdtemp(join(tmpdir(), 'fas-speech-'));
    const file = join(dir, 'clip.m4a');
    const generate = () => {
      stage = 'synthesize audio';
      const { samples, sampleRate } = tts.generate({
        text: job.text,
        sid,
        speed: 1,
        enableExternalBuffer: false,
      });
      if (!samples.length) throw new Error('Kokoro returned no samples.');
      stage = 'encode AAC';
      execFileSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'f32le',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          '-i',
          'pipe:0',
          '-af',
          'apad=whole_dur=1',
          '-c:a',
          'aac',
          '-b:a',
          '32k',
          '-movflags',
          '+faststart',
          file,
        ],
        { input: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength) },
      );
      stage = 'decode and check AAC';
      const decoded = execFileSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-xerror',
          '-i',
          file,
          '-map',
          '0:a:0',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          '-f',
          'f32le',
          'pipe:1',
        ],
        { maxBuffer: 32_000_000 },
      );
      if (!decoded.length) throw new Error('AAC export could not be decoded.');
      const pcm = new Float32Array(decoded.buffer, decoded.byteOffset, decoded.length / 4);
      new AudioBurstCheck(sampleRate).scan(pcm);
    };
    try {
      generate();
    } catch (err) {
      if (!(err instanceof AudioQualityError)) throw err;
      console.warn(`Clip ${job.clipId}: ${err.message}. Regenerating once.`);
      await report('retrying', err.message);
      generate();
    }
    stage = 'upload AAC';
    await request(`${clipPath}/result`, {
      method: 'PUT',
      headers: { 'Content-Type': CONTENT_TYPE, 'X-Lease-Token': job.leaseToken },
      body: await readFile(file),
    });
    console.log(`Published shared clip ${job.clipId}.`);
  } catch (error) {
    await report(
      'failed',
      error instanceof AudioQualityError ? error.message : `Could not ${stage}.`,
    );
    throw error;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
