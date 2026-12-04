export class AudioQualityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioQualityError';
  }
}

/**
 * Scan decoded mono PCM without buffering a chapter. A severe burst has at least
 * 0.5 ms of samples at or above 150% of full scale in a 10 ms window.
 */
export class AudioBurstCheck {
  private readonly windowFrames: number;
  private readonly badFrames: number;
  private readonly over: number[] = [];
  private frames = 0;

  constructor(private readonly sampleRate: number) {
    if (!Number.isFinite(sampleRate) || sampleRate < 1)
      throw new Error('Invalid audio sample rate');
    this.windowFrames = Math.max(1, Math.round(sampleRate * 0.01));
    this.badFrames = Math.ceil(sampleRate * 0.0005);
  }

  scan(samples: Float32Array) {
    for (const sample of samples) {
      if (!Number.isFinite(sample))
        throw new AudioQualityError('Decoded audio contains invalid samples');
      if (Math.abs(sample) >= 1.5) {
        const start = this.frames - this.windowFrames + 1;
        while (this.over.length && this.over[0]! < start) this.over.shift();
        this.over.push(this.frames);
        if (this.over.length >= this.badFrames) {
          const seconds = (this.over[0]! / this.sampleRate).toFixed(3);
          throw new AudioQualityError(`Severe audio burst at ${seconds} s after AAC decoding`);
        }
      }
      this.frames++;
    }
  }
}
