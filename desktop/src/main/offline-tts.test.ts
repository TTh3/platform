import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ENGLISH_LEXICON, type OfflineTts, offlineLexicons, speakOffline } from './offline-tts.js';

import { packageById } from './voices.js';

describe('English dictionary configuration (#940)', () => {
  it('supplements English while original entries win and Spanish/Mandarin stay unchanged', () => {
    const resources = mkdtempSync(join(tmpdir(), 'fas-lexicon-'));
    try {
      writeFileSync(join(resources, ENGLISH_LEXICON), 'fixture');
      const pkg = packageById('kokoro@v1.0');
      const original = [
        join('installed', 'lexicon-us-en.txt'),
        join('installed', 'lexicon-zh.txt'),
      ];
      expect(offlineLexicons(pkg, 'installed', 'en', resources)).toEqual([
        join(resources, ENGLISH_LEXICON),
        ...original,
      ]);
      for (const language of ['es', 'zh'] as const)
        expect(offlineLexicons(pkg, 'installed', language, resources)).toEqual(original);
      expect(() => offlineLexicons(pkg, 'installed', 'en', join(resources, 'missing'))).toThrow(
        'dictionary is missing',
      );
    } finally {
      rmSync(resources, { recursive: true, force: true });
    }
  });
});

describe('safe native synthesis (#931)', () => {
  it('uses the null-checked configuration API with the requested voice and speed', () => {
    const audio = { samples: new Float32Array([0.1]), sampleRate: 24_000 };
    const generate = vi.fn(() => audio);
    expect(speakOffline({ generate }, '你好。', 51, 1.25)).toBe(audio);
    expect(generate).toHaveBeenCalledWith({
      text: '你好。',
      generationConfig: { sid: 51, speed: 1.25 },
      enableExternalBuffer: false,
    });
  });

  it('reports an unpronounceable word and can speak the next request on the same model', () => {
    const generate = vi
      .fn<OfflineTts['generate']>()
      .mockReturnValueOnce({ samples: new Float32Array(), sampleRate: 0 })
      .mockReturnValueOnce({ samples: new Float32Array([0.1]), sampleRate: 24_000 });
    const tts = { generate };
    expect(() => speakOffline(tts, 'bookshop', 3, 1)).toThrow('could not pronounce');
    expect(speakOffline(tts, 'hello', 3, 1).samples).toHaveLength(1);
  });

  it('does not send punctuation-only input or invalid parameters into native code', () => {
    const generate = vi.fn<OfflineTts['generate']>();
    expect(speakOffline({ generate }, '?! … 😀', 3, 1).samples).toHaveLength(0);
    for (const [sid, speed] of [
      [-1, 1],
      [0.5, 1],
      [3, NaN],
      [3, 0],
    ])
      expect(() => speakOffline({ generate }, 'hello', sid!, speed!)).toThrow('Invalid voice');
    expect(generate).not.toHaveBeenCalled();
  });
});
