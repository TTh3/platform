import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { EncoderRelay, type TtsPort, TtsProcess } from './engine.js';

/** A stand-in utility process: answers each `say` with one sample, and can exit. */
function fakePort() {
  const sent: unknown[] = [];
  const emitter = new EventEmitter();
  const port = {
    postMessage: (m: { type: string; id?: number }) => {
      sent.push(m);
      if (m.type === 'say')
        queueMicrotask(() =>
          emitter.emit('message', {
            type: 'said',
            id: m.id,
            samples: new Float32Array(1),
            sampleRate: 24_000,
            loadMs: 5,
          }),
        );
      if (m.type === 'install')
        queueMicrotask(() => {
          emitter.emit('message', { type: 'progress', stage: 'download', fraction: 0.5 });
          emitter.emit('message', { type: 'installed' });
        });
    },
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
    kill: () => emitter.emit('exit', 0),
  };
  return { port: port as unknown as TtsPort, sent, emitter };
}

describe('TtsProcess', () => {
  it('keeps the actual background-priority result for diagnostics without failing speech', async () => {
    const fake = fakePort();
    const tts = new TtsProcess(() => fake.port);
    const speech = tts.say('kokoro@v1.0', 'Hello.', 0, 1, 'en', 1);
    fake.emitter.emit('message', {
      type: 'scheduling',
      priority: { requested: 'low', applied: false, error: 'unavailable' },
    });
    await speech;
    expect(tts.scheduling).toEqual({ requested: 'low', applied: false, error: 'unavailable' });
    tts.close();
    expect(tts.scheduling?.applied).toBe(false);
  });

  it('starts the process on first use, answers requests, and ends it on close', async () => {
    let forks = 0;
    const fake = fakePort();
    const tts = new TtsProcess(() => {
      forks++;
      return fake.port;
    });
    const progress: unknown[] = [];
    await tts.install(
      'kokoro@v1.0',
      (stage, fraction) => progress.push([stage, fraction]),
      'http://x/m.tar.bz2',
    );
    expect(progress).toEqual([['download', 0.5]]);
    const speech = await tts.say('kokoro@v1.0', '你好。', 47, 1, 'zh', 2);
    expect([speech.sampleRate, speech.loadMs]).toEqual([24_000, 5]);
    expect(fake.sent).toEqual([
      { type: 'install', pkg: 'kokoro@v1.0', source: 'http://x/m.tar.bz2' },
      {
        type: 'say',
        id: 1,
        pkg: 'kokoro@v1.0',
        text: '你好。',
        sid: 47,
        speed: 1,
        language: 'zh',
        threads: 2,
      },
    ]);
    expect(forks).toBe(1);
    // A request in flight fails when the process goes
    fake.port.postMessage = () => {};
    const pending = tts.say('kokoro@v1.0', 'x', 0, 1, 'en', 1);
    tts.close();
    await expect(pending).rejects.toThrow();
  });

  it('ignores the old utility process exiting after a replacement starts', async () => {
    const old = fakePort();
    old.port.kill = () => true; // Electron reports the exit asynchronously.
    const replacement = fakePort();
    const processes = [old, replacement];
    const tts = new TtsProcess(() => processes.shift()!.port);
    await tts.say('kokoro@v1.0', 'Hello.', 0, 1, 'en', 1);
    tts.close();
    const speech = tts.say('kokoro@v1.0', 'Again.', 0, 1, 'en', 1);
    old.emitter.emit('exit', 0);
    expect((await speech).sampleRate).toBe(24_000);
  });

  it('stops automatic process replacements after a native crash until the run closes', async () => {
    const first = fakePort();
    first.port.postMessage = () => {};
    const next = fakePort();
    let forks = 0;
    const crashes: Error[] = [];
    const tts = new TtsProcess(
      () => (++forks === 1 ? first.port : next.port),
      (error) => crashes.push(error),
    );
    const speech = tts.say('kokoro@v1.0', 'bookshop', 3, 1, 'en', 1);
    first.emitter.emit('exit', 139);
    await expect(speech).rejects.toThrow('the TTS process ended');
    await expect(tts.say('kokoro@v1.0', 'hello', 3, 1, 'en', 1)).rejects.toThrow('next run');
    expect(forks).toBe(1);
    expect(crashes).toHaveLength(1);
    tts.close();
    expect((await tts.say('kokoro@v1.0', 'hello', 3, 1, 'en', 1)).samples).toHaveLength(1);
    expect(forks).toBe(2);
    tts.close();
    expect(crashes).toHaveLength(1);
  });

  it('allows an explicit model installation retry after the installer process crashes', async () => {
    const first = fakePort();
    first.port.postMessage = () => {};
    const next = fakePort();
    const processes = [first, next];
    const tts = new TtsProcess(() => processes.shift()!.port);
    const install = tts.install('kokoro@v1.0', () => {});
    first.emitter.emit('exit', 1);
    await expect(install).rejects.toThrow('the TTS process ended');
    await expect(tts.install('kokoro@v1.0', () => {})).resolves.toBeUndefined();
    expect(next.sent).toEqual([{ type: 'install', pkg: 'kokoro@v1.0' }]);
    tts.close();
  });
});

describe('EncoderRelay', () => {
  it('sends samples over and turns the finished file back into bytes', async () => {
    const sent: { type: string; id: number }[] = [];
    const relay = new EncoderRelay((m) => sent.push(m));
    const encoding = relay.start(24_000);
    encoding.write(new Float32Array(2));
    const file = encoding.finish();
    relay.receive({ type: 'done', id: 1, file: new Uint8Array([1, 2]).buffer });
    expect(await file).toEqual(new Uint8Array([1, 2]));
    expect(sent.map((m) => m.type)).toEqual(['start', 'write', 'finish']);
  });

  it('fails a finish after an encoder error, and when the window closes', async () => {
    const relay = new EncoderRelay(() => {});
    const broken = relay.start(24_000);
    relay.receive({ type: 'error', id: 1, message: 'bad data' });
    await expect(broken.finish()).rejects.toThrow('bad data');
    const lost = relay.start(24_000).finish();
    const notFinished = relay.start(24_000);
    relay.closed();
    await expect(lost).rejects.toThrow('the encoder window closed');
    await expect(notFinished.finish()).rejects.toThrow('the encoder window closed');
  });

  it('cancels an outstanding finish and ignores late encoder replies', async () => {
    const sent: { type: string; id: number }[] = [];
    const relay = new EncoderRelay((m) => sent.push(m));
    const encoding = relay.start(24_000);
    const pending = encoding.finish();
    expect(encoding.finish()).toBe(pending);
    encoding.cancel();
    relay.receive({ type: 'error', id: 1, message: 'late error' });
    await expect(pending).rejects.toThrow('encoding cancelled');
    encoding.cancel();
    expect(sent.map((message) => message.type)).toEqual(['start', 'finish', 'cancel']);
  });
});
