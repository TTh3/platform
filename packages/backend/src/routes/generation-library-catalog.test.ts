import { describe, expect, it } from 'vitest';

// Read the inventory independently: route tests deliberately mock the JSON module.
const nodeModule = <T>(name: string) => import(/* @vite-ignore */ name) as Promise<T>;
const fs = await nodeModule<{ readFileSync(file: URL, encoding: 'utf8'): string }>('node:fs');
const catalog = JSON.parse(
  fs.readFileSync(new URL('../../config/legacy-audio-library.json', import.meta.url), 'utf8'),
) as {
  id: string;
  appId: string;
  text: string;
  textChars: number;
  url: string;
  sha256: string | null;
  voice: string | null;
  durationMs: number | null;
  review: string;
  provenance: { sourceRepository: string; sourceRevision: string; kind: string };
}[];

describe('legacy audio inventory contract', () => {
  it('contains unique, bounded cursor IDs and pinned generated-audio provenance with public URLs', () => {
    expect(catalog.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    for (const entry of catalog) {
      expect(entry.id).toMatch(/^legacy:[a-z][a-z0-9-]{0,30}:[A-Za-z0-9_./-]{1,400}$/);
      expect(entry.id.startsWith(`legacy:${entry.appId}:`)).toBe(true);
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);
      expect(entry.appId).not.toBe('poetry'); // Its shelf vendors existing D1 artifacts.
      expect(Array.from(entry.text).length).toBeLessThanOrEqual(500);
      expect(entry.textChars).toBeGreaterThanOrEqual(Array.from(entry.text).length);
      expect(Number.isSafeInteger(entry.textChars)).toBe(true);
      if (entry.sha256 !== null) expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
      if (entry.durationMs !== null) expect(entry.durationMs).toBeGreaterThan(0);
      expect(entry.review).toBe('unreviewed');
      expect(entry.provenance.sourceRepository).toBe(`freeappstore-online/${entry.appId}`);
      expect(entry.provenance.sourceRevision).toMatch(/^[a-f0-9]{40}$/);
      expect(['external-generated', 'bundled-generated']).toContain(entry.provenance.kind);
      const url = new URL(entry.url);
      expect(url.protocol).toBe('https:');
      expect(url.username).toBe('');
      expect(url.password).toBe('');
      expect(['huggingface.co', `${entry.appId}.freeappstore.online`]).toContain(url.hostname);
      if (url.hostname === 'huggingface.co')
        expect(url.pathname).toMatch(/\/resolve\/[a-f0-9]{40}\//);
      expect(url.pathname).toMatch(/\.(m4a|mp3|wav|ogg)$/);
      expect(url.pathname).not.toMatch(/\/human(?:\/|[-_.])|\/silence\.wav$/);
    }
  });
});
