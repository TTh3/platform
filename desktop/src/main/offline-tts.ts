import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { VoicePackage } from './voices.js';

export interface OfflineTts {
  generate(request: {
    text: string;
    generationConfig: { sid: number; speed: number };
    enableExternalBuffer: boolean;
  }): {
    samples: Float32Array;
    sampleRate: number;
  };
}

/**
 * The legacy node addon dereferences a null audio result when no token can be generated (#931).
 * Its configuration API checks that result and returns empty audio instead. Use that API for
 * every native request, and fail the attempt normally when the model cannot pronounce its input.
 */
export function speakOffline(tts: OfflineTts, text: string, sid: number, speed: number) {
  if (!Number.isInteger(sid) || sid < 0 || !Number.isFinite(speed) || speed < 0.5 || speed > 2)
    throw new Error('Invalid voice or speech speed.');
  // Punctuation alone is a boundary, not speech; some models generate noise for it.
  if (!/[\p{L}\p{N}]/u.test(text)) return { samples: new Float32Array(), sampleRate: 24_000 };
  const audio = tts.generate({
    text,
    generationConfig: { sid, speed },
    enableExternalBuffer: false, // Electron's V8 refuses buffers it does not own.
  });
  if (!audio.samples.length || !Number.isFinite(audio.sampleRate) || audio.sampleRate <= 0)
    throw new Error('The voice model could not pronounce this text.');
  return audio;
}

/**
 * As android `KokoroSynthesizer.load`: no dataDir (sherpa-onnx 2.x phonemizes through the lexicons;
 * Mandarin is looked up in lexicon-zh), and the Mandarin number and date rules only for Mandarin,
 * where they would otherwise read digits in English text as Chinese. MeloTTS is a VITS model with
 * one lexicon for Mandarin and English.
 */
export function loadOfflineTts(
  pkg: VoicePackage,
  modelRoot: string,
  mandarin: boolean,
  threads: number,
): OfflineTts {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as {
    OfflineTts: new (config: unknown) => OfflineTts;
  };
  const file = (name: string) => join(modelRoot, name);
  const model =
    pkg.engine === 'melo'
      ? {
          vits: {
            model: file('model.onnx'),
            lexicon: file('lexicon.txt'),
            tokens: file('tokens.txt'),
            dictDir: file('dict'),
          },
        }
      : {
          kokoro: {
            model: file('model.onnx'),
            voices: file('voices.bin'),
            tokens: file('tokens.txt'),
            lexicon: [file('lexicon-us-en.txt'), file('lexicon-zh.txt')].join(','),
            dictDir: file('dict'),
          },
        };
  return new sherpa.OfflineTts({
    model: { ...model, numThreads: threads, provider: 'cpu' },
    ruleFsts: mandarin ? pkg.rules.map(file).join(',') : '',
  });
}
