import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, statfsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import bz2 from 'unbzip2-stream';
import { spaceNeeded, type VoicePackage } from './voices.js';

/**
 * A voice package (`voices.ts`, a catalogue model) as packaged for sherpa-onnx, the phones' package
 * (android `KokoroModel`, #731): downloaded on request from its pinned sherpa-onnx release asset,
 * checked against its pinned SHA-256 before anything is unpacked, and kept in userData until deleted.
 */

const MARKER = 'installed';

/** Free bytes on the disk holding `path` (which must exist), or null when the system won't say. */
export function freeBytes(path: string): number | null {
  try {
    const fs = statfsSync(path);
    return fs.bavail * fs.bsize;
  } catch (err) {
    console.warn('model: free storage unknown', err);
    return null;
  }
}

export const modelInstalled = (dir: string) => existsSync(join(dir, MARKER));

/** `download` while it downloads (of its known size), then `unpack` (of the archive read). */
export type InstallProgress = (stage: 'download' | 'unpack', fraction: number) => void;

/** Calls `report` with whole percents only, not for every chunk. */
function counter(total: number, stage: 'download' | 'unpack', report: InstallProgress) {
  let bytes = 0;
  let last = -1;
  return (n: number) => {
    bytes += n;
    const percent = Math.min(100, Math.floor((bytes * 100) / total));
    if (percent !== last) report(stage, percent / 100);
    last = percent;
    return bytes;
  };
}

/**
 * Downloads, verifies and unpacks `pkg` into `dir` unless it is there. Only regular files and
 * directories are unpacked, each inside `dir` (node-tar refuses paths that leave it). Anything
 * that fails leaves nothing behind. Refused, with nothing downloaded, while `free` storage (of
 * `dir`'s parent) is under `spaceNeeded(pkg)`.
 */
export async function installModel(
  dir: string,
  pkg: VoicePackage,
  progress: InstallProgress,
  source = pkg.url,
  sha256 = pkg.sha256,
  free = freeBytes(dirname(dir)),
): Promise<void> {
  if (modelInstalled(dir)) return;
  const needed = spaceNeeded(pkg);
  if (free !== null && free < needed)
    throw new Error(
      `Not enough free storage for the voice model. It needs ${Math.floor(needed / 1e6)} MB free, so 1 GB is left after it installs.`,
    );
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const archive = join(dir, 'download.part');
  try {
    const response = await fetch(source);
    if (!response.ok || !response.body)
      throw new Error(`The voice model didn't download (HTTP ${response.status}).`);
    const hash = createHash('sha256');
    const downloaded = counter(pkg.downloadBytes, 'download', progress);
    let size = 0;
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          hash.update(chunk);
          size = downloaded(chunk.length);
          done(null, chunk);
        },
      }),
      createWriteStream(archive),
    );
    if (hash.digest('hex') !== sha256)
      throw new Error(
        'The voice model download did not match its checksum. Nothing was installed.',
      );
    const read = counter(size, 'unpack', progress);
    await pipeline(
      createReadStream(archive).on('data', (chunk) => read(chunk.length)),
      bz2(),
      tar.x({
        cwd: dir,
        strict: true,
        filter: (_path, entry) =>
          'type' in entry && (entry.type === 'File' || entry.type === 'Directory'),
      }),
    );
    await writeFile(join(dir, MARKER), '');
  } finally {
    await rm(archive, { force: true });
    if (!modelInstalled(dir)) await rm(dir, { recursive: true, force: true });
  }
}
