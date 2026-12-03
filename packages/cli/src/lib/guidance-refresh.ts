import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { APP_STARTER_CONFIG, getTemplateFiles } from './starter-foundation.js';

const HEADING = '# Editable FreeAppStore starter';
const BODY_START = 'This source is app-owned after scaffolding.';
const GUIDE_URL_PREFIX = 'https://github.com/freeappstore-online/platform/blob/main/';

export interface GuidanceRefresh {
  /** Why nothing changes, when `changed` is false. */
  status: 'updated' | 'current' | 'no-block' | 'no-file';
  before: string;
  after: string;
}

/** The current starter CLAUDE.md, read from the starter module so it never drifts. */
function currentStarterText(): string {
  return getTemplateFiles(APP_STARTER_CONFIG)['CLAUDE.md']!;
}

/**
 * Replace the platform-owned starter block of an app's CLAUDE.md. The block is the
 * heading line plus the body from "This source is app-owned..." to its last guide
 * URL line (before any later heading). Lines between the heading and the body, and
 * everything before the heading or after the block, are app-specific and kept.
 */
export function refreshGuidanceText(
  existing: string,
  starter = currentStarterText(),
): GuidanceRefresh {
  const lines = existing.split('\n');
  const head = lines.findIndex((l) => l.trim() === HEADING);
  const start = lines.findIndex((l, i) => i > head && l.trim().startsWith(BODY_START));
  if (head < 0 || start < 0) return { status: 'no-block', before: existing, after: existing };
  let end = start;
  for (let i = start + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]!); i++) {
    if (lines[i]!.trim().startsWith(GUIDE_URL_PREFIX)) end = i;
  }
  const starterLines = starter.replace(/\n+$/, '').split('\n');
  const bodyStart = starterLines.findIndex((l) => l.startsWith(BODY_START));
  const next = [
    ...lines.slice(0, head),
    starterLines[0]!,
    ...lines.slice(head + 1, start),
    ...starterLines.slice(bodyStart),
    ...lines.slice(end + 1),
  ].join('\n');
  return { status: next === existing ? 'current' : 'updated', before: existing, after: next };
}

/** Minimal line diff: the changed middle between the common prefix and suffix. */
export function diffLines(before: string, after: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [
    ...a.slice(p, a.length - s).map((l) => `- ${l}`),
    ...b.slice(p, b.length - s).map((l) => `+ ${l}`),
  ].join('\n');
}

export async function refreshGuidance(
  dir: string,
  opts: { dryRun?: boolean } = {},
): Promise<GuidanceRefresh & { diff: string }> {
  const path = join(dir, 'CLAUDE.md');
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return { status: 'no-file', before: '', after: '', diff: '' };
  }
  const result = refreshGuidanceText(text);
  if (result.status === 'updated' && !opts.dryRun) await writeFile(path, result.after);
  return { ...result, diff: diffLines(result.before, result.after) };
}
