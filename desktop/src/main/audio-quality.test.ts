import { describe, expect, it } from 'vitest';
import { AudioBurstCheck, AudioQualityError } from './audio-quality.js';

describe('decoded audio burst check', () => {
  it('ignores normal overshoot and isolated samples across a long recording', () => {
    const check = new AudioBurstCheck(24_000);
    expect(() => check.scan(new Float32Array(2400).fill(1.3))).not.toThrow();
    for (let i = 0; i < 20; i++) {
      const samples = new Float32Array(241);
      samples[0] = 2;
      check.scan(samples);
    }
  });

  it('reports the start of a burst split across decoder chunks', () => {
    const check = new AudioBurstCheck(24_000);
    check.scan(new Float32Array(14_640));
    check.scan(new Float32Array(6).fill(-2));
    expect(() => check.scan(new Float32Array(6).fill(2))).toThrow(
      new AudioQualityError('Severe audio burst at 0.610 s after AAC decoding'),
    );
  });
});
