import { assertPackageExport, packageName, publicAsset, readProject, resolveLocal, resolveStylesheet } from './files.js';

// MIT-licensed browser compilers; no licensed Node emulation or server build.
const ESBUILD = 'https://cdn.jsdelivr.net/npm/esbuild-wasm@0.25.12';
const TAILWIND = 'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.1.18/dist/index.global.js';
const PARENTS = new Set(['https://freeappstore.online', 'https://console.freeappstore.online']);
let connected = false;
let port;
let revision;
let running = false;
let failed = false;
const urls = [];
const send = (type, extra = {}) => port?.postMessage({ type, revision, ...extra });
const describe = (error) => String(error?.message || error || 'Unknown preview error').slice(0, 2000);
const fail = (error) => { failed = true; send('error', { error: describe(error) }); };
window.addEventListener('error', (event) => fail(event.error || event.message));
window.addEventListener('unhandledrejection', (event) => fail(event.reason));
window.addEventListener('pagehide', () => { for (const url of urls) URL.revokeObjectURL(url); port?.close(); });

window.addEventListener('message', (event) => {
  if (connected || event.source !== parent || !PARENTS.has(event.origin) || event.data?.type !== 'fas-preview-connect' || typeof event.data?.nonce !== 'string' || !event.ports[0]) return;
  connected = true;
  port = event.ports[0];
  port.onmessage = async ({ data }) => {
    if (running || data?.type !== 'snapshot' || !data.files || typeof data.revision !== 'string') return;
    running = true;
    revision = data.revision;
    try { await start(data.files); } catch (error) { fail(error); }
  };
  port.start();
  send('connected', { nonce: event.data.nonce });
});
parent.postMessage({ type: 'fas-preview-ready' }, '*');

async function start(files) {
  if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') throw new Error('This browser cannot run the preview compiler. Open the published app instead.');
  const { html, entry, dependencies, root } = readProject(files);
  send('status', { message: 'Preparing dependencies…' });
  const packages = new Map();
  const dependencyEntries = new Map();
  async function packageInfo(name) {
    if (!packages.has(name)) {
      const range = dependencies[name];
      if (typeof range !== 'string' || !/^[~^<>=\d.*| -]+$/.test(range) || /[<>|]/.test(range)) throw new Error(`Dependency ${name} needs a published npm version for browser preview.`);
      packages.set(name, fetch(`https://cdn.jsdelivr.net/npm/${name}@${encodeURIComponent(range)}/package.json`, { credentials: 'omit' }).then(async (res) => {
        if (!res.ok) throw new Error(`Cannot load ${name}@${range} (HTTP ${res.status}). Check the dependency or retry the preview.`);
        const pkg = await res.json();
        if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version)) throw new Error(`Invalid package version returned for ${name}.`);
        return pkg;
      }));
    }
    return packages.get(name);
  }
  async function version(name) { return (await packageInfo(name)).version; }
  async function dependency(specifier, importer) {
    const name = packageName(specifier);
    const pkg = await packageInfo(name);
    assertPackageExport(specifier, pkg, importer);
    const resolved = pkg.version;
    // Including react-dom in React's own deps query creates a second React
    // module URL. Every SDK/renderer must share the same hook dispatcher.
    const peers = name === 'react' ? '' : name === 'react-dom' ? `react@${react}` : `react@${react},react-dom@${reactDom}`;
    const url = `https://esm.sh/${name}@${resolved}${specifier.slice(name.length)}?${peers ? `deps=${peers}&` : ''}target=es2022`;
    if (!dependencyEntries.has(url)) {
      dependencyEntries.set(url, fetch(url, { credentials: 'omit' }).then(async (response) => {
        if (!response.ok) throw new Error(`Cannot load dependency ${specifier} (${name}@${resolved}, HTTP ${response.status}). Imported by ${importer}. Check its published entry or network access. URL: ${url}`);
        await response.arrayBuffer(); // Finish the entry download before module execution.
        return { specifier, importer, url };
      }).catch((error) => {
        if (error instanceof TypeError) throw new Error(`Network request failed for dependency ${specifier} (${name}@${resolved}). Imported by ${importer}. Check your connection or CDN access. URL: ${url}`);
        throw error;
      }));
    }
    await dependencyEntries.get(url);
    return url;
  }
  const [react, reactDom] = await Promise.all([version('react'), version('react-dom')]);
  const esbuild = await import(`${ESBUILD}/esm/browser.min.js`);
  await esbuild.initialize({ wasmURL: `${ESBUILD}/esbuild.wasm` });
  send('status', { message: 'Compiling preview…' });
  let hasStyles = false;
  const assetUrls = new Map();
  function assetUrl(path) {
    if (!assetUrls.has(path)) {
      const mime = { svg: 'image/svg+xml', txt: 'text/plain', json: 'application/json' }[path.split('.').pop()];
      if (!mime) throw new Error(`Asset ${path} needs the production asset pipeline. Browser previews support text and SVG assets.`);
      const url = URL.createObjectURL(new Blob([files[path]], { type: mime }));
      urls.push(url); assetUrls.set(path, url);
    }
    return assetUrls.get(path);
  }
  const result = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic',
    sourcemap: 'inline', sourcesContent: true,
    define: { 'import.meta.env': JSON.stringify({ DEV: true, PROD: false, MODE: 'development', BASE_URL: '/' }), 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'workspace', setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === 'entry-point') return { path: args.path, namespace: 'workspace' };
        if (args.path.startsWith('.') || args.path.startsWith('/')) return { path: resolveLocal(files, args.importer, args.path), namespace: 'workspace' };
        if (/^(https?:|node:|virtual:)/.test(args.path)) throw new Error(`Import ${args.path} requires the production build and is unavailable in this preview.`);
        return { path: await dependency(args.path, args.importer), external: true };
      });
      build.onLoad({ filter: /.*/, namespace: 'workspace' }, (args) => {
        const text = files[args.path];
        if (typeof text !== 'string') throw new Error(`Missing file: ${args.path}`);
        if (/\bimport\.meta\.glob\b|\?worker\b|\bnew\s+Worker\b/.test(text)) throw new Error(`${args.path} uses a Vite or worker transform. Use the live app for this feature.`);
        if (args.path.endsWith('.css')) {
          hasStyles = true;
          const css = resolveStylesheet(files, args.path, assetUrl);
          // Execute style insertions in module order, rather than asynchronous
          // onLoad completion order (which can reverse the CSS cascade).
          return { contents: `const style=document.createElement('style');style.type='text/tailwindcss';style.textContent=${JSON.stringify(css)};document.head.append(style);`, loader: 'js' };
        }
        if (args.path.endsWith('.svg')) return { contents: text, loader: 'dataurl' };
        if (args.path.endsWith('.txt')) return { contents: text, loader: 'text' };
        const ext = args.path.split('.').pop();
        const loader = { ts: 'ts', tsx: 'tsx', js: 'jsx', jsx: 'jsx', json: 'json' }[ext];
        if (!loader) throw new Error(`The file ${args.path} needs the production asset pipeline.`);
        return { contents: text, loader };
      });
    } }],
  });
  // Parse the app's real HTML, but execute only the module entry compiled above.
  // All app code stays inside this project's separate preview origin.
  const app = new DOMParser().parseFromString(html, 'text/html');
  if (app.querySelectorAll('script').length !== 1) throw new Error('Extra HTML scripts need the production build. This preview runs the app module entry only.');
  for (const script of app.querySelectorAll('script')) script.remove();
  for (const element of app.querySelectorAll('base,meta[http-equiv],link[rel="manifest"]')) element.remove();
  for (const link of app.querySelectorAll('link[rel="stylesheet"]')) {
    const href = link.getAttribute('href');
    if (!href || href.startsWith('https://')) continue;
    const cssPath = publicAsset(files, root, href, location.href)?.path || resolveLocal(files, `${root}index.html`, href);
    const style = document.createElement('style'); style.type = 'text/tailwindcss';
    style.textContent = resolveStylesheet(files, cssPath, assetUrl); link.replaceWith(style); hasStyles = true;
  }
  const attributes = ['src', 'href', 'poster'];
  function rewriteAsset(element) {
    if (!(element instanceof Element)) return;
    for (const attribute of attributes) {
      const value = element.getAttribute(attribute);
      if (!value || /^(?:blob:|data:|#)/.test(value)) continue;
      const asset = publicAsset(files, root, value, location.href);
      if (asset) element.setAttribute(attribute, `${assetUrl(asset.path)}${asset.hash}`);
    }
  }
  for (const element of app.querySelectorAll('[src],[href],[poster]')) rewriteAsset(element);
  // React creates images after the HTML has loaded; remap their public asset
  // URLs too. Navigation links with no corresponding file stay untouched.
  const observer = new MutationObserver((records) => {
    try {
      for (const record of records) {
        if (record.type === 'attributes') rewriteAsset(record.target);
        for (const node of record.addedNodes) if (node instanceof Element) {
          rewriteAsset(node);
          for (const element of node.querySelectorAll('[src],[href],[poster]')) rewriteAsset(element);
        }
      }
    } catch (error) { fail(error); }
  });
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: attributes });
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  document.querySelector('#preview-starting')?.remove();
  document.body.append(...app.body.childNodes);
  for (const node of app.head.childNodes) document.head.append(node);
  if (hasStyles) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = TAILWIND;
      script.onload = resolve; script.onerror = () => reject(new Error('Cannot load the preview styles compiler. Check your connection and retry.')); document.head.append(script);
    });
  }
  const output = result.outputFiles.find((file) => file.path.endsWith('.js')) || result.outputFiles[0];
  const url = URL.createObjectURL(new Blob([output.text], { type: 'text/javascript' })); urls.push(url);
  const importStarted = performance.now();
  try { await import(url); }
  catch (error) {
    if (/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(describe(error))) {
      const blocked = performance.getEntriesByType('resource').filter((entry) => entry.startTime >= importStarted && entry.responseStatus >= 400 && /^https:\/\/(?:esm\.sh|cdn\.jsdelivr\.net)\//.test(entry.name)).slice(-3);
      const detail = blocked.map((entry) => {
        const remote = new URL(entry.name);
        return `${remote.origin}${remote.pathname} (HTTP ${entry.responseStatus})`;
      }).join('; ');
      const entries = await Promise.all(dependencyEntries.values());
      const dependencies = [...new Set(entries.map((item) => `${item.specifier} from ${item.importer}`))].slice(0, 5).join('; ');
      throw new Error(detail
        ? `A preview dependency failed to load: ${detail}. Starting ${entry}. Check the dependency version or CDN access.`
        : `The preview could not load a dependency while starting ${entry}. Entries: ${dependencies}. Check your connection and the packages' browser exports, then retry.`);
    }
    throw error;
  }
  if (!failed) send('running');
}
