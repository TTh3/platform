import { describe, expect, it } from 'vitest';
import { publicTranslations } from '../lib/public-translations.js';

// Independent file read: route suites replace the import with small license fixtures.
const nodeModule = <T>(name: string) => import(/* @vite-ignore */ name) as Promise<T>;
const fs = await nodeModule<{ readFileSync(path: URL, encoding: 'utf8'): string }>('node:fs');
const catalog: unknown = JSON.parse(
  fs.readFileSync(new URL('../../config/public-translations.json', import.meta.url), 'utf8'),
);

describe('imported public translation snapshot', () => {
  it('publishes every imported pair without silently dropping text or recording credits', () => {
    expect(Array.isArray(catalog)).toBe(true);
    const original = catalog as { id: string; sourceAudio: unknown[]; targetAudio: unknown[] }[];
    expect(original.length).toBeGreaterThan(0);
    const safe = publicTranslations(catalog);
    expect(safe).toHaveLength(original.length);
    const byId = new Map(original.map((entry) => [entry.id, entry]));
    expect(byId.size).toBe(original.length);
    for (const entry of safe) {
      expect(entry.sourceAudio.length).toBe(byId.get(entry.id)!.sourceAudio.length);
      expect(entry.targetAudio.length).toBe(byId.get(entry.id)!.targetAudio.length);
      expect(entry.sourceText.trim()).not.toBe('');
      expect(entry.targetText.trim()).not.toBe('');
      expect(entry.review).toBe('unreviewed');
    }
  });
});
