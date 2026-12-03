import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diffLines, refreshGuidance, refreshGuidanceText } from './guidance-refresh.js';

const NEW_STARTER = `# Editable FreeAppStore starter

This source is app-owned after scaffolding. NEW rules.
Use Settings.

Canonical source and guidance:
https://github.com/freeappstore-online/platform/blob/main/docs/a.md
https://github.com/freeappstore-online/platform/blob/main/docs/b.md
`;

// Shape of sayback/CLAUDE.md: app-specific lines between the heading and the block.
const OLD = `# Editable FreeAppStore starter

**Never generate audio locally.** Recordings are requested from the platform's community generation:
see docs/audio-generation.md.

This source is app-owned after scaffolding. OLD rules.
Keep a reachable Profile in both auth states.

Canonical source and guidance:
https://github.com/freeappstore-online/platform/blob/main/docs/a.md

## My app notes
Keep this.
`;

describe('refreshGuidanceText', () => {
  it('replaces the block and keeps app-specific lines before and after', () => {
    const r = refreshGuidanceText(OLD, NEW_STARTER);
    expect(r.status).toBe('updated');
    expect(r.after).toContain('**Never generate audio locally.**');
    expect(r.after).toContain('NEW rules.');
    expect(r.after).toContain('docs/b.md');
    expect(r.after).not.toContain('OLD rules');
    expect(r.after).not.toContain('Profile');
    expect(r.after).toContain('## My app notes\nKeep this.');
  });

  it('is idempotent', () => {
    const once = refreshGuidanceText(OLD, NEW_STARTER).after;
    expect(refreshGuidanceText(once, NEW_STARTER).status).toBe('current');
  });

  it('keeps lines above the heading', () => {
    const r = refreshGuidanceText(`Intro line\n\n${OLD}`, NEW_STARTER);
    expect(r.after.startsWith('Intro line\n\n# Editable')).toBe(true);
  });

  it('reports no block and changes nothing without the starter heading', () => {
    const text = '# myapp\n\nJust notes.\n';
    const r = refreshGuidanceText(text, NEW_STARTER);
    expect(r.status).toBe('no-block');
    expect(r.after).toBe(text);
  });

  it('works against the real starter text', () => {
    const r = refreshGuidanceText(OLD);
    expect(r.status).toBe('updated');
    expect(r.after).toContain('Settings');
    expect(r.after).toContain('## My app notes');
  });
});

describe('diffLines', () => {
  it('shows only the changed middle', () => {
    expect(diffLines('a\nb\nc', 'a\nx\nc')).toBe('- b\n+ x');
  });
});

describe('refreshGuidance (files)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fas-guidance-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('writes unless dry-run', async () => {
    await writeFile(join(dir, 'CLAUDE.md'), OLD);
    const dry = await refreshGuidance(dir, { dryRun: true });
    expect(dry.status).toBe('updated');
    expect(dry.diff).toContain('- ');
    expect(await readFile(join(dir, 'CLAUDE.md'), 'utf8')).toBe(OLD);
    await refreshGuidance(dir);
    expect(await readFile(join(dir, 'CLAUDE.md'), 'utf8')).not.toBe(OLD);
  });

  it('reports a missing file', async () => {
    expect((await refreshGuidance(dir)).status).toBe('no-file');
  });
});
