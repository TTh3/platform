/** Browser preview source rules. No credentials or package scripts are executed. */
export function normalizePath(path) {
  const parts = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new Error('Import leaves the workspace.');
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

export function resolveLocal(files, importer, request) {
  const path = normalizePath(request.startsWith('/') ? `${importer.startsWith('web/') ? 'web/' : ''}${request}` : `${importer.slice(0, importer.lastIndexOf('/') + 1)}${request}`);
  for (const candidate of [path, ...['.tsx', '.ts', '.jsx', '.js', '.json', '.css', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'].map((ext) => path + ext)]) {
    if (Object.hasOwn(files, candidate)) return candidate;
  }
  throw new Error(`Cannot find ${request} imported by ${importer || 'index.html'}.`);
}

export function packageName(specifier) {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
}

export function readProject(files) {
  const htmlPath = files['web/index.html'] !== undefined ? 'web/index.html' : 'index.html';
  const html = files[htmlPath];
  if (typeof html !== 'string') throw new Error('This preview needs an index.html and a browser JavaScript entry.');
  const entries = [...html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>|<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["'][^>]*>/gi)];
  if (entries.length !== 1) throw new Error('This preview supports one module entry in index.html. Use the live app for other build configurations.');
  const request = entries[0][1] || entries[0][2];
  const root = htmlPath === 'index.html' ? '' : 'web/';
  const entry = request.startsWith('/') ? normalizePath(root + request) : normalizePath(root + request);
  if (!Object.hasOwn(files, entry)) throw new Error(`The entry ${entry} is missing from the workspace.`);
  let dependencies = {};
  for (const path of ['package.json', ...(root ? ['web/package.json'] : [])]) {
    if (!files[path]) continue;
    let pkg;
    try { pkg = JSON.parse(files[path]); } catch { throw new Error(`${path} is not valid JSON.`); }
    dependencies = { ...dependencies, ...pkg.devDependencies, ...pkg.dependencies };
  }
  if (!dependencies.react || !dependencies['react-dom']) throw new Error('This browser preview currently supports React apps. Use the live app for other frameworks.');
  return { html, entry, dependencies, root };
}

export function previewCss(css) {
  // The browser compiler observes rendered SDK components, replacing disk scanning.
  const unsupported = [...css.matchAll(/@import\s+["']([^"']+)["']/g)].map((m) => m[1]).filter((path) => path !== 'tailwindcss' && !/^https:\/\//.test(path));
  if (unsupported.length) throw new Error(`CSS imports need the production build: ${unsupported.join(', ')}.`);
  return css.replace(/@import\s+["']tailwindcss["'];?/g, '').replace(/@source\s+[^;]+;/g, '');
}
