import { describe, expect, it } from 'vitest';
// Public ESM also runs unchanged in the isolated preview origin.
// @ts-expect-error The runtime is plain JavaScript, deliberately outside the console bundle.
import { readProject, resolveLocal, previewCss } from '../../../public/preview/files.js';

describe('browser workspace source resolution', () => {
  const files = {
    'package.json': JSON.stringify({ dependencies: { '@freeappstore/sdk': '^0.21.22' } }),
    'web/package.json': JSON.stringify({ dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' } }),
    'web/index.html': '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
    'web/src/main.tsx': 'import App from "./App";',
    'web/src/App.tsx': 'export default function App() {}',
    'web/src/screens/index.tsx': 'export {}',
  };
  it('keeps the actual nested starter entry and root SDK dependencies', () => {
    const project = readProject(files);
    expect(project.entry).toBe('web/src/main.tsx');
    expect(project.dependencies['@freeappstore/sdk']).toBe('^0.21.22');
    expect(resolveLocal(files, project.entry, './App')).toBe('web/src/App.tsx');
    expect(resolveLocal(files, project.entry, './screens')).toBe('web/src/screens/index.tsx');
  });
  it('reports unavailable entries, unsupported CSS and unresolved source imports', () => {
    expect(() => readProject({ ...files, 'web/index.html': '<script type="module" src="/missing.tsx"></script>' })).toThrow('missing');
    expect(() => resolveLocal(files, 'web/src/main.tsx', '../../../secret')).toThrow('leaves the workspace');
    expect(() => resolveLocal(files, 'web/src/main.tsx', './Missing')).toThrow('Cannot find');
    expect(() => previewCss('@import "some-postcss-plugin";')).toThrow('production build');
  });
  it('preserves Tailwind 4 themes and CSS while replacing disk source scanning', () => {
    const result = previewCss('@import "tailwindcss";\n@source "../node_modules/@freeappstore/sdk/dist";\n@theme { --color-paper: white; }\nbody { margin: 0; }');
    expect(result).not.toContain('@source');
    expect(result).not.toContain('@import "tailwindcss"');
    expect(result).toContain('@theme');
    expect(result).toContain('body { margin: 0; }');
  });
});

// @ts-expect-error Shared public browser runtime module has no TS declarations.
import { publicAsset, resolveStylesheet } from '../../../public/preview/files.js';

it('resolves local CSS imports and SVG URLs relative to each stylesheet', () => {
  const files = {
    'web/src/index.css': '@import "tailwindcss"; @import "./theme.css"; body{background:url("/mark.svg#logo")}',
    'web/src/theme.css': '.logo{background:url(./icons/check.svg)}',
    'web/src/icons/check.svg': '<svg />',
    'web/public/mark.svg': '<svg />',
  };
  const css = resolveStylesheet(files, 'web/src/index.css', (path: string) => `blob:${path}`);
  expect(css).toContain('.logo{background:url("blob:web/src/icons/check.svg")}');
  expect(css).toContain('body{background:url("blob:web/public/mark.svg#logo")}');
  expect(css).not.toContain('@import');
  expect(() => resolveStylesheet({ ...files, 'web/src/theme.css': '.logo{background:url(./missing.svg)}' }, 'web/src/index.css', () => '')).toThrow('missing.svg');
});

it('maps real public asset references without treating screen navigation as an asset', () => {
  const files = { 'web/public/logo.svg': '<svg />' };
  const base = 'https://preview-test.freeappstore.online/';
  expect(publicAsset(files, 'web/', '/logo.svg?v=2#mark', base)).toEqual({ path: 'web/public/logo.svg', hash: '#mark' });
  expect(publicAsset(files, 'web/', '/list', base)).toBeNull();
  expect(publicAsset(files, 'web/', 'https://other.example/logo.svg', base)).toBeNull();
  expect(publicAsset({ 'web/src/private.svg': '<svg />' }, 'web/', '/%2e%2e%2fsrc/private.svg', base)).toBeNull();
});


it('resolves root-relative CSS imports from public while retaining source imports', () => {
  const files = {
    'web/src/index.css': '@import "/theme.css"; @import "/src/other.css";',
    'web/public/theme.css': '.public { color: red; }',
    'web/src/other.css': '.source { color: blue; }',
  };
  const css = resolveStylesheet(files, 'web/src/index.css', () => '');
  expect(css).toContain('.public { color: red; }');
  expect(css).toContain('.source { color: blue; }');
});

// @ts-expect-error Shared public runtime module has no TS declarations.
import { assertPackageExport } from '../../../public/preview/files.js';

it('reports an SDK subpath/version mismatch with its importing source file', () => {
  const sdk = { version: '0.14.36', exports: { '.': './dist/index.js', './ui': './dist/ui.js', './hooks': './dist/hooks.js' } };
  expect(() => assertPackageExport('@freeappstore/sdk/persist', sdk, 'web/src/data/saved.ts')).toThrow('@freeappstore/sdk@0.14.36');
  expect(() => assertPackageExport('@freeappstore/sdk/persist', sdk, 'web/src/data/saved.ts')).toThrow('web/src/data/saved.ts');
  expect(() => assertPackageExport('@freeappstore/sdk/ui', sdk, 'web/src/App.tsx')).not.toThrow();
});

it('honors conditional roots and wildcard subpaths without inventing private exports', () => {
  expect(() => assertPackageExport('react', { version: '19.0.0', exports: { import: './index.js', default: './index.js' } }, 'main.tsx')).not.toThrow();
  expect(() => assertPackageExport('react/private', { version: '19.0.0', exports: { import: './index.js' } }, 'main.tsx')).toThrow('not exported');
  const pkg = { version: '1.0.0', exports: { './features/*': './dist/*.js', './features/private/*': null } };
  expect(() => assertPackageExport('example/features/public', pkg, 'main.tsx')).not.toThrow();
  expect(() => assertPackageExport('example/features/private/key', pkg, 'main.tsx')).toThrow('not exported');
  expect(() => assertPackageExport('legacy/internal.js', { version: '1.0.0' }, 'main.tsx')).not.toThrow();
});
