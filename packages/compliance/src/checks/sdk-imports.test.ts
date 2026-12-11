import { describe, expect, it } from 'vitest';
import { mapFileSource } from '../lib/file-source.js';
import { checkSdkImports, sdkModuleImports, sdkRangeBefore } from './sdk-imports.js';

const app = (spec: string, code: string, more: Record<string, string> = {}) =>
  mapFileSource(
    new Map(
      Object.entries({
        'web/package.json': JSON.stringify({ dependencies: { '@freeappstore/sdk': spec } }),
        'web/src/saved.ts': code,
        ...more,
      }),
    ),
  );

describe('SDK import dependencies', () => {
  it.each([
    ['0.16.17', 'persist', 'fail'],
    ['0.16.18', 'persist', 'pass'],
    ['0.16.20', 'backup', 'fail'],
    ['0.16.21', 'backup', 'pass'],
    ['^0.14.25', 'persist', 'fail'],
    ['~0.15.9', 'backup', 'fail'],
    ['^0.16.0', 'persist', 'pass'],
    ['~0.16.17', 'persist', 'pass'],
    ['workspace:*', 'persist', 'pass'],
    ['latest', 'persist', 'pass'],
    ['>=0.14.0', 'persist', 'pass'],
    ['^0.14.0 || ^0.22.0', 'persist', 'pass'],
  ])('checks only proven incompatibility for %s/%s', async (spec, entry, status) => {
    const result = await checkSdkImports(
      app(spec, `import { x } from '@freeappstore/sdk/${entry}';`),
    );
    expect(result.status).toBe(status);
    if (status === 'fail') {
      expect(result.detail).toContain('web/src/saved.ts:1');
      expect(result.detail).toContain('web/package.json');
      expect(result.detail).toContain(spec);
    }
  });
  it('reads the nearest declared SDK rather than a different workspace version', async () => {
    const source = app('^0.22.0', 'export * from "@freeappstore/sdk/persist"', {
      'package.json': JSON.stringify({ dependencies: { '@freeappstore/sdk': '^0.14.25' } }),
    });
    expect((await checkSdkImports(source)).status).toBe('pass');
  });
  it('uses installed public exports when a compatible broad range resolves to an older package', async () => {
    const source = app('^0.16.0', 'import { getPreference } from "@freeappstore/sdk/persist";', {
      'node_modules/@freeappstore/sdk/package.json': JSON.stringify({
        version: '0.16.17',
        exports: { '.': './dist/index.js', './ui': './dist/ui.js' },
      }),
    });
    const result = await checkSdkImports(source);
    expect(result.status).toBe('fail');
    expect(result.detail).toContain('installed @freeappstore/sdk@0.16.17');
  });
  it('does not guess private file exports when the installed package has no exports map', async () => {
    const source = app('workspace:*', 'import "@freeappstore/sdk/custom";', {
      'web/node_modules/@freeappstore/sdk/package.json': JSON.stringify({ version: '0.99.0' }),
    });
    expect((await checkSdkImports(source)).status).toBe('pass');
  });
  it('does not query a remote adapter for nonexistent installed packages', async () => {
    const original = app('latest', 'import "@freeappstore/sdk/persist";');
    const reads: string[] = [];
    await checkSdkImports({
      list: original.list,
      read: async (path) => {
        reads.push(path);
        return original.read(path);
      },
    });
    expect(reads.some((path) => path.includes('node_modules'))).toBe(false);
  });
});

it('parses only real imports, reexports, dynamic imports and unshadowed require calls', () => {
  const source = `
    // import x from '@freeappstore/sdk/persist';
    /* require('@freeappstore/sdk/backup') */
    const example = "import x from '@freeappstore/sdk/example'";
    const template = \`require('@freeappstore/sdk/template')\`;
    const regex = /require\\('@freeappstore.sdk.regex'\\)/;
    const markup = <pre>import x from '@freeappstore/sdk/jsx'</pre>;
    import type { Record } from '@freeappstore/sdk/persist';
    export { inspectBackup } from '@freeappstore/sdk/backup';
    export * from '@freeappstore/sdk/ui';
    const dynamic = import('@freeappstore/sdk/hooks');
    const required = require('@freeappstore/sdk/real');
    object.require('@freeappstore/sdk/property');
    const unknown = import(prefix + '/persist');
  `;
  expect(sdkModuleImports(source, 'web/src/App.tsx').map((item) => item.specifier)).toEqual([
    '@freeappstore/sdk/persist',
    '@freeappstore/sdk/backup',
    '@freeappstore/sdk/ui',
    '@freeappstore/sdk/hooks',
    '@freeappstore/sdk/real',
  ]);
  expect(
    sdkModuleImports(
      `function f(require) { return require('@freeappstore/sdk/persist'); }`,
      'file.js',
    ),
  ).toEqual([]);
  expect(
    sdkModuleImports(`import storage = require('@freeappstore/sdk/persist');`, 'file.ts'),
  ).toHaveLength(1);
});

it('leaves malformed source to the compiler instead of guessing imports', async () => {
  expect(
    sdkModuleImports(
      `const example = 'unterminated; import x from '@freeappstore/sdk/persist'`,
      'file.ts',
    ),
  ).toEqual([]);
  expect(
    (await checkSdkImports(app('broken version', 'import "@freeappstore/sdk/persist";'))).status,
  ).toBe('pass');
});

it('handles bounded ranges without treating their lower bound as their upper bound', () => {
  expect(sdkRangeBefore('<0.16.18', '0.16.18')).toBe(true);
  expect(sdkRangeBefore('<=0.16.17', '0.16.18')).toBe(true);
  expect(sdkRangeBefore('<=0.16.18', '0.16.18')).toBe(false);
  expect(sdkRangeBefore('^0.16.17', '0.16.18')).toBe(false);
});
