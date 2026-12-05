import { describe, expect, it, vi } from 'vitest';
import { type OfflineTts, speakOffline } from './offline-tts.js';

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
