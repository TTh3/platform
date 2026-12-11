import { parse } from '@babel/parser';
import type { FileSource } from '../lib/file-source.js';
import type { CheckResult } from '../types.js';

const SDK = '@freeappstore/sdk';
const MINIMUM: Record<string, string> = {
  '@freeappstore/sdk/persist': '0.16.18',
  '@freeappstore/sdk/backup': '0.16.21',
};
type Node = Record<string, unknown>;
type Import = { specifier: string; line: number };
type Package = {
  name?: string;
  version?: string;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  exports?: unknown;
};

function walk(value: unknown, visit: (node: Node) => void): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  const node = value as Node;
  if (typeof node.type !== 'string') return;
  visit(node);
  for (const [key, child] of Object.entries(node)) {
    if (['loc', 'start', 'end', 'extra', 'comments', 'errors'].includes(key)) continue;
    walk(child, visit);
  }
}
function bindsRequire(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const node = value as Node;
  if (node.type === 'Identifier') return node.name === 'require';
  if (node.type === 'RestElement') return bindsRequire(node.argument);
  if (node.type === 'AssignmentPattern') return bindsRequire(node.left);
  if (node.type === 'ArrayPattern') return (node.elements as unknown[]).some(bindsRequire);
  if (node.type === 'ObjectPattern')
    return (node.properties as Node[]).some((property) =>
      bindsRequire(property.type === 'RestElement' ? property.argument : property.value),
    );
  return false;
}

/** Parse syntax, never comments, string examples, regex literals or JSX text. */
export function sdkModuleImports(code: string, path: string): Import[] {
  let ast: unknown;
  try {
    ast = parse(code, {
      sourceType: 'unambiguous',
      attachComment: false,
      createImportExpressions: true,
      allowReturnOutsideFunction: true,
      plugins: [
        ...(/\.[cm]?tsx?$/.test(path) ? ['typescript' as const] : []),
        ...(/\.[jt]sx$/.test(path) ? ['jsx' as const] : []),
      ],
    });
  } catch {
    return [];
  } // Syntax failures belong to compiler checks, not guessed imports.
  let shadowedRequire = false;
  walk(ast, (node) => {
    if (
      (node.type === 'VariableDeclarator' || node.type === 'TSImportEqualsDeclaration') &&
      bindsRequire(node.id)
    )
      shadowedRequire = true;
    if (
      ['ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier'].includes(
        String(node.type),
      ) &&
      bindsRequire(node.local)
    )
      shadowedRequire = true;
    if (node.type === 'CatchClause' && bindsRequire(node.param)) shadowedRequire = true;
    if (
      /Function|Method/.test(String(node.type)) &&
      (bindsRequire(node.id) || (Array.isArray(node.params) && node.params.some(bindsRequire)))
    )
      shadowedRequire = true;
  });
  const imports: Import[] = [];
  walk(ast, (node) => {
    let source: unknown;
    if (
      [
        'ImportDeclaration',
        'ExportNamedDeclaration',
        'ExportAllDeclaration',
        'ImportExpression',
      ].includes(String(node.type))
    )
      source = node.source;
    if (node.type === 'TSImportType') source = node.argument;
    if (node.type === 'TSExternalModuleReference') source = node.expression;
    const callee = node.callee as Node | undefined;
    if (
      node.type === 'CallExpression' &&
      !shadowedRequire &&
      callee?.type === 'Identifier' &&
      callee.name === 'require'
    )
      source = (node.arguments as unknown[])[0];
    if (!source || typeof source !== 'object') return;
    const literal = source as Node;
    const template =
      literal.type === 'TemplateLiteral' &&
      Array.isArray(literal.expressions) &&
      literal.expressions.length === 0
        ? ((literal.quasis as Node[])[0]?.value as { cooked?: unknown } | undefined)
        : undefined;
    const specifier = literal.type === 'StringLiteral' ? literal.value : template?.cooked;
    if (typeof specifier !== 'string' || (specifier !== SDK && !specifier.startsWith(`${SDK}/`)))
      return;
    const loc = literal.loc as { start?: { line?: number } } | undefined;
    imports.push({ specifier, line: loc?.start?.line ?? 1 });
  });
  return imports;
}

type Version = [number, number, number];
function version(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}
function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
/** Only exact versions and simple, provably bounded ranges are evaluated. */
export function sdkRangeBefore(spec: string, minimum: string): boolean {
  const floor = version(minimum)!;
  const exact = version(spec.trim());
  if (exact) return compare(exact, floor) < 0;
  const range = /^(\^|~)(\d+\.\d+\.\d+)$/.exec(spec.trim());
  if (range) {
    const lower = version(range[2]!)!;
    const upper: Version =
      range[1] === '~'
        ? [lower[0], lower[1] + 1, 0]
        : lower[0] > 0
          ? [lower[0] + 1, 0, 0]
          : lower[1] > 0
            ? [0, lower[1] + 1, 0]
            : [0, 0, lower[2] + 1];
    return compare(upper, floor) <= 0;
  }
  const bound = /^(<|<=)\s*(\d+\.\d+\.\d+)$/.exec(spec.trim());
  if (bound) return compare(version(bound[2]!)!, floor) < (bound[1] === '<' ? 1 : 0);
  return false;
}

function exported(pkg: Package, specifier: string): boolean | null {
  if (!Object.hasOwn(pkg, 'exports')) return null;
  const key = specifier === SDK ? '.' : `.${specifier.slice(SDK.length)}`;
  const entries = pkg.exports;
  if (
    entries &&
    typeof entries === 'object' &&
    !Array.isArray(entries) &&
    Object.keys(entries).some((entry) => entry.startsWith('.'))
  ) {
    const map = entries as Record<string, unknown>;
    if (Object.hasOwn(map, key)) return map[key] !== null;
    const pattern = Object.keys(map)
      .filter((entry) => {
        const star = entry.indexOf('*');
        return (
          star >= 0 &&
          key.startsWith(entry.slice(0, star)) &&
          key.endsWith(entry.slice(star + 1)) &&
          key.length >= entry.length - 1
        );
      })
      .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)[0];
    return pattern ? map[pattern] !== null : false;
  }
  return key === '.' && entries !== null;
}

export async function sdkImportProblems(source: FileSource): Promise<string[]> {
  const paths = new Set<string>();
  for await (const path of source.list()) paths.add(path);
  const packages = new Map<string, Promise<Package | null>>();
  const readPackage = (path: string): Promise<Package | null> => {
    if (!packages.has(path))
      packages.set(
        path,
        source.read(path).then((text) => {
          if (!text) return null;
          try {
            const pkg = JSON.parse(text);
            return pkg && typeof pkg === 'object' && !Array.isArray(pkg) ? pkg : null;
          } catch {
            return null;
          }
        }),
      );
    return packages.get(path)!;
  };
  const installed = new Map<string, Promise<Package | null>>();
  const installedAt = (dir: string): Promise<Package | null> => {
    if (!installed.has(dir))
      installed.set(
        dir,
        (async () => {
          const path = `${dir}node_modules/${SDK}/package.json`;
          // Remote source adapters have no installed dependency tree. Avoid a
          // network read for every nonexistent node_modules/package.json.
          if (
            !paths.has(path) &&
            !(await source.listDir?.(`${dir}node_modules/${SDK}`))?.includes('package.json')
          )
            return null;
          return readPackage(path);
        })(),
      );
    return installed.get(dir)!;
  };
  const problems: string[] = [];
  const scripts = [...paths].filter(
    (path) =>
      /\.(?:[cm]?[jt]sx?)$/.test(path) && !/(?:^|\/)(?:node_modules|dist|\.git)\//.test(path),
  );
  const contents = new Map<string, string | null>();
  // A remote source adapter may fetch each file. Keep concurrency bounded,
  // rather than turning preflight into one network round trip per script.
  for (let index = 0; index < scripts.length; index += 8) {
    await Promise.all(
      scripts.slice(index, index + 8).map(async (path) => {
        contents.set(path, await source.read(path));
      }),
    );
  }
  for (const path of scripts) {
    const code = contents.get(path);
    if (!code?.includes(SDK)) continue;
    const imports = sdkModuleImports(code, path);
    if (!imports.length) continue;
    let directory = path.slice(0, path.lastIndexOf('/') + 1);
    let declared: { path: string; spec: string } | null = null;
    while (true) {
      const manifest = `${directory}package.json`;
      const pkg = paths.has(manifest) ? await readPackage(manifest) : null;
      const spec = pkg?.dependencies?.[SDK] ?? pkg?.devDependencies?.[SDK];
      if (typeof spec === 'string') {
        declared = { path: manifest, spec };
        break;
      }
      if (!directory) break;
      directory = directory.slice(0, directory.slice(0, -1).lastIndexOf('/') + 1);
    }
    let actual: Package | null = null;
    let installedDirectory = declared?.path.slice(0, -'package.json'.length) ?? directory;
    while (true) {
      actual = await installedAt(installedDirectory);
      if (actual || !installedDirectory) break;
      installedDirectory = installedDirectory.slice(
        0,
        installedDirectory.slice(0, -1).lastIndexOf('/') + 1,
      );
    }
    const seen = new Set<string>();
    for (const { specifier, line } of imports) {
      if (seen.has(specifier)) continue;
      seen.add(specifier);
      const minimum = MINIMUM[specifier];
      if (declared && minimum && sdkRangeBefore(declared.spec, minimum)) {
        problems.push(
          `${path}:${line} imports ${specifier}, but ${declared.path} declares ${SDK} ${declared.spec}; that range cannot provide this entry (first published in ${minimum}). Select a compatible SDK deliberately and refresh its dependency lock, or change the import; preserve newer existing dependencies.`,
        );
      } else if (actual && exported(actual, specifier) === false) {
        problems.push(
          `${path}:${line} imports ${specifier}, but installed ${SDK}${actual.version ? `@${actual.version}` : ''} does not export this entry. Update the import or deliberately update the installed SDK and dependency lock.`,
        );
      }
    }
  }
  return problems;
}

export async function checkSdkImports(source: FileSource): Promise<CheckResult> {
  const problems = await sdkImportProblems(source);
  return {
    name: 'SDK import dependencies',
    status: problems.length ? 'fail' : 'pass',
    detail: problems.length
      ? problems.join('\n')
      : 'No proven SDK import/dependency conflict found; unknown dependency ranges are not evaluated.',
    ...(problems.length
      ? {
          suggestions: [
            'Inspect the app’s declared/resolved SDK and its public exports before selecting a compatible version; do not silently downgrade an existing SDK.',
          ],
        }
      : {}),
  };
}
