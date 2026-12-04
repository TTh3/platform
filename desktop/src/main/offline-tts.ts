import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { VoicePackage } from './voices.js';

export interface OfflineTts {
  generate(request: { text: string; sid: number; speed: number; enableExternalBuffer: boolean }): {
    samples: Float32Array;
    sampleRate: number;
  };
}
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as {
  OfflineTts: new (config: unknown) => OfflineTts;
};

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
