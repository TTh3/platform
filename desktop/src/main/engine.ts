import { AudioQualityError } from './audio-quality.js';
import type { Encoding, Language, Speech } from './kokoro.js';
import type { InstallProgress } from './model.js';
import type { BackgroundPriority } from './process-priority.js';
import type { TtsRequest } from './tts.js';

/** What `TtsProcess` needs of Electron's `UtilityProcess`. */
export interface TtsPort {
  postMessage(message: TtsRequest): void;
  on(event: 'message', listener: (message: TtsReply) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  kill(): boolean;
}

type TtsReply =
  | { type: 'scheduling'; priority: BackgroundPriority }
  | { type: 'progress'; stage: 'download' | 'unpack'; fraction: number }
  | { type: 'installed' }
  | { type: 'said'; id: number; samples: Float32Array; sampleRate: number; loadMs: number }
  | { type: 'error'; id?: number; message: string };

/**
 * The TTS utility process (`tts.ts`) seen from the main process: started on first use, one
 * request at a time, ended by `close` (which frees the model's memory). A request in flight when
 * it exits fails.
 */
export class TtsProcess {
  /** Actual OS result, available once the child has started; kept for diagnostics after a run. */
  scheduling: BackgroundPriority | null = null;
  private port: TtsPort | null = null;
  /** A native crash ends this run; do not feed other apps to a replacement process immediately. */
  private crashed: Error | null = null;
  private ids = 0;
  private pending = new Map<number, { resolve: (s: Speech) => void; reject: (e: Error) => void }>();
  private installing: {
    progress: InstallProgress;
    resolve: () => void;
    reject: (e: Error) => void;
  } | null = null;

  constructor(
    private readonly fork: () => TtsPort,
    private readonly onCrash: (error: Error) => void = () => {},
  ) {}

  private started(): TtsPort {
    if (this.crashed) throw this.crashed;
    if (this.port) return this.port;
    const port = this.fork();
    this.scheduling = null;
    this.port = port;
    port.on('message', (m) => {
      if (this.port === port) this.receive(m);
    });
    port.on('exit', () => {
      if (this.port !== port) return;
      this.port = null;
      this.crashed = new Error('the TTS process ended; generation will retry on the next run');
      this.failAll(this.crashed);
      this.onCrash(this.crashed);
    });
    return port;
  }

  private failAll(err: Error) {
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
    this.installing?.reject(err);
    this.installing = null;
  }

  private receive(m: TtsReply) {
    if (m.type === 'scheduling') {
      this.scheduling = m.priority;
      return;
    }
    if (m.type === 'progress') return this.installing?.progress(m.stage, m.fraction);
    if (m.type === 'installed' || (m.type === 'error' && m.id === undefined)) {
      const install = this.installing;
      this.installing = null;
      return m.type === 'installed' ? install?.resolve() : install?.reject(new Error(m.message));
    }
    const request = this.pending.get(m.id!);
    this.pending.delete(m.id!);
    if (m.type === 'said') request?.resolve(m);
    else request?.reject(new Error(m.message));
  }

  /** Downloads, verifies and unpacks voice package `pkg` (`model.ts`) in the process. */
  install(pkg: string, progress: InstallProgress, source?: string): Promise<void> {
    // Installing is an explicit user action and must remain retryable after a failed installer.
    if (!this.port) this.crashed = null;
    return new Promise((resolve, reject) => {
      const port = this.started();
      this.installing = { progress, resolve, reject };
      try {
        port.postMessage({ type: 'install', pkg, ...(source && { source }) });
      } catch (error) {
        this.installing = null;
        reject(error);
      }
    });
  }

  say(
    pkg: string,
    text: string,
    sid: number,
    speed: number,
    language: Language,
    threads: number,
  ): Promise<Speech> {
    const id = ++this.ids;
    return new Promise((resolve, reject) => {
      const port = this.started();
      this.pending.set(id, { resolve, reject });
      try {
        port.postMessage({ type: 'say', id, pkg, text, sid, speed, language, threads });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** Ends the process: the model's memory is freed, a request in flight fails. */
  close(): void {
    const port = this.port;
    this.port = null;
    this.crashed = null;
    port?.kill();
    this.failAll(new Error('stopped'));
  }
}

/** The hidden window's encoder messages (`src/renderer/contribute.ts`). */
export type EncoderRequest =
  | { type: 'start'; id: number; sampleRate: number }
  | { type: 'write'; id: number; samples: Float32Array }
  | { type: 'finish'; id: number }
  | { type: 'cancel'; id: number };
export type EncoderReply =
  | { type: 'done'; id: number; file: ArrayBuffer }
  | { type: 'error'; id: number; message: string; audioQuality?: boolean };

type EncodingSession = {
  error?: Error;
  pending?: { resolve: (b: Uint8Array) => void; reject: (e: Error) => void };
  result?: Promise<Uint8Array>;
};

/**
 * AAC encodings in the hidden window, which has WebCodecs (the main process has none): samples
 * go over as they are spoken, the finished MP4 comes back as bytes.
 */
export class EncoderRelay {
  private ids = 0;
  private active = new Map<number, EncodingSession>();

  constructor(private readonly send: (message: EncoderRequest) => void) {}

  start(sampleRate: number): Encoding {
    const id = ++this.ids;
    const session: EncodingSession = {};
    this.active.set(id, session);
    try {
      this.send({ type: 'start', id, sampleRate });
    } catch (error) {
      this.active.delete(id);
      throw error;
    }
    return {
      write: (samples) => {
        if (this.active.has(id) && !session.error) this.send({ type: 'write', id, samples });
      },
      finish: () => {
        if (session.result) return session.result;
        if (session.error) {
          this.active.delete(id);
          return Promise.reject(session.error);
        }
        session.result = new Promise<Uint8Array>((resolve, reject) => {
          session.pending = { resolve, reject };
        });
        try {
          this.send({ type: 'finish', id });
        } catch (error) {
          this.active.delete(id);
          session.pending!.reject(error instanceof Error ? error : new Error(String(error)));
        }
        return session.result;
      },
      cancel: () => {
        if (!this.active.delete(id)) return;
        session.error = new Error('encoding cancelled');
        session.pending?.reject(session.error);
        this.send({ type: 'cancel', id });
      },
    };
  }

  receive(message: EncoderReply): void {
    const session = this.active.get(message.id);
    if (!session) return;
    if (message.type === 'error') {
      session.error = message.audioQuality
        ? new AudioQualityError(message.message)
        : new Error(message.message);
      if (!session.pending) return;
      session.pending.reject(session.error);
    } else {
      if (!session.pending) return;
      session.pending.resolve(new Uint8Array(message.file));
    }
    this.active.delete(message.id);
  }

  /** The window went away: every encoding in hand fails, even before finish. */
  closed(): void {
    const error = new Error('the encoder window closed');
    for (const session of this.active.values()) {
      session.error = error;
      session.pending?.reject(error);
    }
    this.active.clear();
  }
}
