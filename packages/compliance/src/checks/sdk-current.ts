import type { FileSource } from '../lib/file-source.js';
import type { CheckResult } from '../types.js';

const NAME = 'SDK is current';
const SDK = '@freeappstore/sdk';

type Version = [number, number, number];

function parse(text: string): Version | null {
  const m = /^(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/.exec(text.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]) || 0, Number(m[3]) || 0];
}

function cmp(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Whether `range` admits `latest`; null when the range form is not understood (workspace:, tags, unions). */
export function rangeAdmits(range: string, latest: string): boolean | null {
  const want = parse(latest);
  const spec = range.trim();
  if (!want || /\|\||\s|^(workspace|file|link|git|https?):/.test(spec)) return null;
  if (spec === '*' || spec === 'latest' || spec === 'x') return true;
  const m = /^(\^|~|>=|=)?\s*v?(.+)$/.exec(spec);
  const base = m ? parse(m[2]!) : null;
  if (!m || !base) return null;
  const op = m[1] ?? '';
  if (op === '>=') return cmp(want, base) >= 0;
  if (cmp(want, base) < 0) return false;
  if (op === '~' || (op === '^' && base[0] === 0 && base[1] > 0)) {
    return want[0] === base[0] && want[1] === base[1];
  }
  if (op === '^') return want[0] === base[0] && (base[0] > 0 || want[1] === base[1]);
  return cmp(want, base) === 0 && /^v?\d+\.\d+\.\d+/.test(m[2]!);
}

async function declaredRange(source: FileSource): Promise<string | null> {
  for (const path of ['web/package.json', 'package.json']) {
    const text = await source.read(path);
    if (!text) continue;
    try {
      const pkg = JSON.parse(text);
      const spec = pkg.dependencies?.[SDK] ?? pkg.devDependencies?.[SDK];
      if (typeof spec === 'string') return spec;
    } catch {}
  }
  return null;
}

/**
 * Warn when the app's declared SDK range cannot install the latest published
 * version. A 0.x caret never crosses a minor (^0.20.0 stays below 0.21.0), so
 * apps silently miss SDK fixes. `latest` is injected because the lookup needs
 * the network; null = lookup failed (offline).
 */
export async function checkSdkCurrent(
  source: FileSource,
  latest: string | null,
): Promise<CheckResult> {
  if (latest === null) {
    return {
      name: NAME,
      status: 'pass',
      detail: 'skipped: could not reach the npm registry (offline?)',
    };
  }
  const range = await declaredRange(source);
  if (range === null) return { name: NAME, status: 'pass', detail: `no ${SDK} dependency` };
  const admits = rangeAdmits(range, latest);
  if (admits !== false) {
    return { name: NAME, status: 'pass', detail: `${SDK} ${range} admits latest ${latest}` };
  }
  return {
    name: NAME,
    status: 'warn',
    detail: `${SDK} ${range} does not admit the latest ${latest}`,
    suggestions: [
      `Update with: pnpm up ${SDK}@latest (or set "${SDK}": "^${latest}" in package.json, then pnpm install). A 0.x caret never crosses a minor, so ^0.20.0 will not pick up 0.21.`,
    ],
  };
}
