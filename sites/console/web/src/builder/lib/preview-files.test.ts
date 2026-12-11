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
