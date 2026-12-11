import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkerReply, WorkerRequest } from './shared.js';

const mocks = vi.hoisted(() => ({
  env: { backends: { onnx: { wasm: { numThreads: 0 } } } },
  generate: vi.fn(),
  load: vi.fn(),
}));
vi.mock('@huggingface/transformers', () => ({ env: mocks.env }));
vi.mock('kokoro-js', () => ({
  env: {},
  KokoroTTS: { from_pretrained: mocks.load },
}));
vi.mock('mp4-muxer', () => ({
  ArrayBufferTarget: class {
    buffer = new ArrayBuffer(2);
  },
  Muxer: class {
    target = { buffer: new ArrayBuffer(2) };
    addAudioChunk() {}
    finalize() {}
  },
}));
const messages: WorkerReply[] = [];
let receive: (event: { data: WorkerRequest }) => void;
const send = (data: WorkerRequest) => receive({ data });
const request = (restRatio = 9): WorkerRequest => ({
  type: 'narrate',
  id: 1,
  text: 'One. Two.',
  voice: 'af_heart',
  speed: 1,
  device: 'wasm',
  compute: { threads: 1, restRatio },
  config: { codec: 'mp4a.40.2', sampleRate: 24_000, numberOfChannels: 1, bitrate: 32000 },
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.resetModules();
  messages.length = 0;
  mocks.env.backends.onnx.wasm.numThreads = 0;
  mocks.generate.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { audio: new Float32Array(24_000) };
  });
  mocks.load.mockImplementation(async () => {
    expect(mocks.env.backends.onnx.wasm.numThreads).toBe(1);
    return { voices: { af_heart: {} }, generate: mocks.generate };
  });
  vi.stubGlobal('postMessage', (message: WorkerReply) => messages.push(message));
  vi.stubGlobal('AudioData', class {});
  vi.stubGlobal(
    'AudioEncoder',
    class {
      state = 'configured';
      configure() {}
      encode() {}
      async flush() {}
      close() {
        this.state = 'closed';
      }
    },
  );
  const { serveKokoroWorker } = await import('./worker.js');
  serveKokoroWorker();
  receive = (globalThis as typeof globalThis & { onmessage: typeof receive }).onmessage;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('configures the actual inference environment before loading and rests between pieces without changing audio timings', async () => {
  send(request());
  await vi.advanceTimersByTimeAsync(999);
  expect(mocks.generate).toHaveBeenCalledTimes(1);
  expect(messages.some((message) => message.type === 'heartbeat')).toBe(true);
  await vi.advanceTimersByTimeAsync(1100);
  expect(mocks.generate).toHaveBeenCalledTimes(2);
  expect(messages.find((message) => message.type === 'done')).toMatchObject({
    segments: [
      [0, 4, 0, 1],
      [5, 9, 1.4, 2.4],
    ],
  });
});
it('does not start the model while paused, keeps sending lease heartbeats, then resumes', async () => {
  send({ type: 'pause', paused: true });
  send(request(0));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(messages.filter((message) => message.type === 'heartbeat').length).toBeGreaterThan(50);
  send({ type: 'pause', paused: false });
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.generate).toHaveBeenCalledTimes(2);
  expect(messages.some((message) => message.type === 'done')).toBe(true);
});
it('cancels during a rest without starting another inference or emitting an output', async () => {
  send(request());
  await vi.advanceTimersByTimeAsync(150);
  send({ type: 'cancel' });
  await vi.advanceTimersByTimeAsync(2000);
  expect(mocks.generate).toHaveBeenCalledTimes(1);
  expect(messages.some((message) => message.type === 'done')).toBe(false);
  expect(messages.find((message) => message.type === 'error')).toMatchObject({
    message: 'cancelled',
  });
});
