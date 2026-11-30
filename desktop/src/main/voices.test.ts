import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VOICE_PACKAGES } from './voices.js';

interface Entry {
  model: string;
  version: string;
  state: string;
  engine: string;
  languages: Record<string, string[]>;
  files: { url: string; bytes: number; sha256: string }[];
  downloadBytes: number;
  installedBytes: number;
  runtimes: Record<string, { status: string }>;
}
const catalogue = (
  JSON.parse(
    readFileSync(
      new URL('../../../packages/backend/config/generation-models.json', import.meta.url),
      'utf8',
    ),
  ) as { models: Entry[] }
).models;

describe('voice packages against the model catalogue (#886)', () => {
  for (const pkg of VOICE_PACKAGES)
    it(`${pkg.id} is an approved entry with the same file, sizes and voices`, () => {
      const entry = catalogue.find((m) => m.model === pkg.model && m.version === pkg.version)!;
      expect(entry.state).toBe('approved');
      expect(entry.files).toEqual([{ url: pkg.url, bytes: pkg.downloadBytes, sha256: pkg.sha256 }]);
      expect(entry.downloadBytes).toBe(pkg.downloadBytes);
      expect(entry.installedBytes).toBe(pkg.installedBytes);
      expect(entry.engine).toBe(
        { kokoro: 'sherpa-onnx-kokoro', melo: 'sherpa-onnx-vits-melo' }[pkg.engine],
      );
      expect([...new Set(Object.values(entry.languages).flat())].sort()).toEqual(
        [...pkg.voices].sort(),
      );
      // The catalogue says this desktop runs it
      expect(entry.runtimes.desktop?.status).toBe('supported');
    });

  it('covers every catalogue entry the desktop is marked to support', () => {
    const supported = catalogue
      .filter((m) => m.runtimes.desktop?.status === 'supported')
      .map((m) => `${m.model}@${m.version}`);
    expect(VOICE_PACKAGES.map((p) => p.id).sort()).toEqual(supported.sort());
  });
});
