// Contribute's TTS process (#837): an Electron utility process, so synthesis and the model's
// unpacking never hold up the main process. It runs sherpa-onnx's offline TTS (CPU) as the phones
// do (android `KokoroSynthesizer`) and installs the model package (`model.ts`). The main process
// ends it after each run, which frees the model's memory.
//
// main → tts: { type: 'install', pkg, source? } | { type: 'say', id, pkg, text, sid, speed, mandarin, threads }
// tts → main: { type: 'progress', stage, fraction } | { type: 'installed' }
//           | { type: 'said', id, samples, sampleRate, loadMs } | { type: 'error', id?, message }

import { join } from 'node:path';
import { installModel } from './model.js';
import { loadOfflineTts, type OfflineTts } from './offline-tts.js';
import { packageById, type VoicePackage } from './voices.js';

export type TtsRequest =
  | { type: 'install'; pkg: string; source?: string }
  | {
      type: 'say';
      id: number;
      /** The voice package's id (`voices.ts`). */
      pkg: string;
      text: string;
      sid: number;
      speed: number;
      mandarin: boolean;
      /** sherpa-onnx threads: Contribute's CPU setting (#830). */
      threads: number;
    };

/** userData: each voice package installs into a folder of its own under it (`VoicePackage.dir`). */
const userData = process.argv[2]!;
const packageDir = (pkg: VoicePackage) => join(userData, pkg.dir);
const port = process.parentPort;
/** The loaded engine: its package, whether it is the Mandarin one, and its threads. */
let engine: { pkg: string; mandarin: boolean; threads: number; tts: OfflineTts } | null = null;

port.on('message', async ({ data }: { data: TtsRequest }) => {
  if (data.type === 'install') {
    try {
      const pkg = packageById(data.pkg);
      await installModel(
        packageDir(pkg),
        pkg,
        (stage, fraction) => port.postMessage({ type: 'progress', stage, fraction }),
        data.source ?? pkg.url,
      );
      port.postMessage({ type: 'installed' });
    } catch (err) {
      port.postMessage({ type: 'error', message: (err as Error).message });
    }
    return;
  }
  try {
    let loadMs = 0;
    if (
      engine?.pkg !== data.pkg ||
      engine.mandarin !== data.mandarin ||
      engine.threads !== data.threads
    ) {
      engine = null; // one engine at a time
      const t = Date.now();
      const pkg = packageById(data.pkg);
      engine = {
        pkg: data.pkg,
        mandarin: data.mandarin,
        threads: data.threads,
        tts: loadOfflineTts(pkg, join(packageDir(pkg), pkg.root), data.mandarin, data.threads),
      };
      loadMs = Date.now() - t;
    }
    const { samples, sampleRate } = engine.tts.generate({
      text: data.text,
      sid: data.sid,
      speed: data.speed,
      enableExternalBuffer: false, // Electron's V8 refuses buffers it doesn't own
    });
    port.postMessage({ type: 'said', id: data.id, samples, sampleRate, loadMs });
  } catch (err) {
    port.postMessage({ type: 'error', id: data.id, message: (err as Error).message });
  }
});
