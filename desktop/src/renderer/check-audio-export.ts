import { AudioSampleSink, BufferSource, Input, MP4 } from 'mediabunny';
import { AudioBurstCheck } from '../main/audio-quality.js';

/** Demux and decode the finished file, including the muxer's timestamps. */
export async function checkAudioExport(file: ArrayBuffer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const input = new Input({ formats: [MP4], source: new BufferSource(file) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || (await track.getNumberOfChannels()) !== 1)
      throw new Error('AAC export has no mono audio track');
    const check = new AudioBurstCheck(await track.getSampleRate());
    let frames = 0;
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        signal?.throwIfAborted();
        const pcm = new Float32Array(sample.numberOfFrames);
        sample.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
        check.scan(pcm);
        frames += pcm.length;
      } finally {
        sample.close();
      }
    }
    if (!frames) throw new Error('AAC export could not be decoded');
  } finally {
    input.dispose();
  }
}
