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

/** Resolve CSS before execution so browser URLs never point at the runtime host. */
export function resolveStylesheet(files, path, assetUrl, stack = []) {
  if (stack.includes(path)) return ''; // Browsers ignore circular CSS imports.
  let css = files[path];
  if (typeof css !== 'string') throw new Error(`Missing stylesheet: ${path}`);
  css = css.replace(/\/\*[\s\S]*?\*\/|@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?([^;]*);/g, (statement, request, conditions) => {
    if (!request || request === 'tailwindcss' || /^https:\/\//.test(request)) return statement;
    if (!request.startsWith('.') && !request.startsWith('/')) throw new Error(`CSS import ${request} in ${path} needs the production build.`);
    if (conditions.trim()) throw new Error(`Conditional CSS import ${request} in ${path} needs the production build.`);
    let imported;
    try { imported = resolveLocal(files, path, request); }
    catch (error) {
      const root = path.startsWith('web/') ? 'web/' : '';
      imported = request.startsWith('/') ? publicAsset(files, root, request, 'https://preview.invalid/')?.path : null;
      if (!imported) throw error;
    }
    return resolveStylesheet(files, imported, assetUrl, [...stack, path]);
  });
  css = previewCss(css);
  return css.replace(/\/\*[\s\S]*?\*\/|url\(\s*(?:["']([^"']*)["']|([^\s)]*))\s*\)/g, (expression, quoted, bare) => {
    const request = quoted ?? bare;
    if (!request || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(request)) return expression;
    const [file] = request.split(/[?#]/);
    const root = path.startsWith('web/') ? 'web/' : '';
    const asset = file.startsWith('/') ? normalizePath(`${root}public/${file}`) : normalizePath(`${path.slice(0, path.lastIndexOf('/') + 1)}${file}`);
    if (!Object.hasOwn(files, asset)) throw new Error(`Cannot find asset ${request} referenced by ${path}.`);
    const hash = request.includes('#') ? request.slice(request.indexOf('#')) : '';
    return `url("${assetUrl(asset)}${hash}")`;
  });
}

/** Match only actual public files, leaving application navigation URLs intact. */
export function publicAsset(files, root, value, base) {
  const url = new URL(value, base);
  if (url.origin !== new URL(base).origin) return null;
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return null; }
  const path = normalizePath(`${root}public/${pathname}`);
  return path.startsWith(`${root}public/`) && Object.hasOwn(files, path) ? { path, hash: url.hash } : null;
}

/** Reject a missing public package entry before a blob import hides its cause. */
export function assertPackageExport(specifier, pkg, importer) {
  if (!Object.hasOwn(pkg, 'exports')) return; // Legacy packages may resolve file paths.
  const name = packageName(specifier);
  const key = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
  let target;
  const exports = pkg.exports;
  if (exports && typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports).some((entry) => entry.startsWith('.'))) {
    if (Object.hasOwn(exports, key)) target = exports[key];
    else {
      const pattern = Object.keys(exports).filter((entry) => {
        const star = entry.indexOf('*');
        return star >= 0 && key.startsWith(entry.slice(0, star)) && key.endsWith(entry.slice(star + 1)) && key.length >= entry.length - 1;
      }).sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)[0];
      if (pattern) target = exports[pattern];
    }
  } else if (key === '.') target = exports;
  if (target !== undefined && target !== null) return;
  throw new Error(`Dependency ${specifier} is not exported by ${name}@${pkg.version}. Imported by ${importer || 'the app entry'}. Update the import or use a package version that exports ${key}.`);
}
