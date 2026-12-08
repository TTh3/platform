import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { minVersion, subset, validRange } from 'semver';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { installCapabilities, resolveCapabilities } from '../lib/capabilities.js';
import { checkCapabilityPackagePrerequisites } from '../lib/capability-definitions.js';
import { getTemplateFiles, substituteAppName } from '../lib/starter-foundation.js';
import { ALL_TEMPLATES, runInit } from './init.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('fresh scaffold capability checks', () => {
  async function scaffold(sdkVersion: string) {
    const root = await mkdtemp(join(tmpdir(), 'fas-init-test-'));
    roots.push(root);
    await writeFile(join(root, 'package.json'), '{}');
    const web = join(root, 'web');
    await mkdir(web, { recursive: true });
    await writeFile(
      join(web, 'package.json'),
      JSON.stringify({
        dependencies: { '@freeappstore/sdk': sdkVersion },
        devDependencies: { 'vite-plugin-pwa': '^1.3.0' },
      }),
    );
    return root;
  }

  it('previews capability writes without touching files', async () => {
    const root = await scaffold('^0.16.39');
    const preview = await installCapabilities(root, ['pwa'], { dryRun: true });
    expect(preview.join('\n')).toContain('CREATE web/src/fas-capabilities/pwa.ts');
    await expect(readFile(join(root, '.fas-capabilities.json'))).rejects.toThrow();
  });

  it.each(['standalone', 'connected'] as const)(
    'gives fresh %s apps the SDK required by the published live recipe',
    (preset) => {
      const files = getTemplateFiles(
        { store: 'apps', nounPlural: 'apps', r2Bucket: 'fas-apps' },
        'generic',
        preset,
      );
      expect(JSON.parse(files['web/package.json']!).dependencies['@freeappstore/sdk']).toBe(
        '^0.22.0',
      );
      // The base scaffold, not only --preset live, is used to compile every
      // optional recipe against installed published SDK declarations in CI.
      const policy = checkCapabilityPackagePrerequisites(
        resolveCapabilities(['live']),
        files['package.json']!,
        files['web/package.json'],
        { minVersion, subset, validRange },
      );
      expect(policy.errors).toEqual([]);
      expect(files['CLAUDE.md']).toContain('/docs/starter-release.md');
    },
  );

  it('starts standalone apps without sign-in and with icon + word nav samples (#885)', () => {
    const files = (preset: 'standalone' | 'connected') =>
      getTemplateFiles(
        { store: 'apps', nounPlural: 'apps', r2Bucket: 'fas-apps' },
        'generic',
        preset,
      )['web/src/App.tsx']!;
    const standalone = files('standalone');
    expect(standalone).not.toMatch(/<Shell[^>]*signIn/);
    expect(standalone).toContain('useSetting(key)');
    expect(
      standalone.match(/\{ label: "[^"]+", href: "\/[^"]*", title: [^}]*icon: <Icon /g),
    ).toHaveLength(3);
    const connected = files('connected');
    expect(connected).toContain('about={ABOUT} signIn>');
    expect(connected).not.toContain('signIn={false}');
    expect(connected).toContain('// The 16px bottom bar');
    expect(connected).toContain('<ConnectedDraft app={fas} />');
  });

  it('requires the SDK API used by the current PWA recipe', async () => {
    const root = await scaffold('^0.16.19');
    const preview = await installCapabilities(root, ['pwa'], { dryRun: true });
    expect(preview.join('\n')).toContain('@freeappstore/sdk >=0.16.39');
    expect(preview.join('\n')).toContain('INCOMPLETE');
    await expect(installCapabilities(root, ['pwa'])).rejects.toThrow('>=0.16.39');
  });

  it('rejects an edited capability file as a conflict', async () => {
    const root = await scaffold('^0.16.39');
    await installCapabilities(root, ['pwa']);
    await writeFile(join(root, 'web/src/fas-capabilities/pwa.ts'), '// app edit');
    await expect(installCapabilities(root, ['pwa'], { dryRun: true })).rejects.toThrow('conflict');
  });
});

it.each(['standalone', 'connected'] as const)('declares a real favicon asset for %s', (preset) => {
  const files = getTemplateFiles(
    { store: 'apps', nounPlural: 'apps', r2Bucket: 'fas-apps' },
    'generic',
    preset,
  );
  const href = /<link[^>]*rel="icon"[^>]*type="image\/svg\+xml"[^>]*href="([^"]+)"/.exec(
    files['web/index.html']!,
  )?.[1];
  expect(href).toBeTruthy();
  expect(files[`web/public${href}`]).toMatch(/<svg\s/);
});

describe('starter display name substitution', () => {
  it.each([
    'Notes [Beta',
    'Notes "Draft"',
    'Budget $&',
    'Budget $$',
    'APPNAME APPID',
    '100% $value {draft} \\ café 📝',
  ])('keeps %s as display text without changing the app ID or generated syntax', (displayName) => {
    const generated = substituteAppName(
      getTemplateFiles(
        { store: 'apps', nounPlural: 'apps', r2Bucket: 'fas-apps' },
        'generic',
        'connected',
      ),
      'review-notes',
      displayName,
    );

    expect(JSON.parse(generated['package.json']!).name).toBe('review-notes');
    expect(JSON.parse(generated['web/package.json']!).name).toBe('@review-notes/web');
    expect(JSON.parse(generated['web/public/manifest.json']!).name).toBe(displayName);
    expect(generated['web/index.html']).toContain(
      `content="${displayName.replaceAll('&', '&amp;').replaceAll('"', '&quot;')} — FreeAppStore"`,
    );

    const app = generated['web/src/App.tsx']!;
    const result = ts.transpileModule(app, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
      reportDiagnostics: true,
    });
    expect(
      (result.diagnostics ?? []).map(({ code, start, messageText }) => ({
        code,
        start,
        messageText,
      })),
    ).toEqual([]);
    const source = ts.createSourceFile(
      'App.tsx',
      app,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const embeddedStrings: string[] = [];
    const collectStrings = (node: ts.Node) => {
      if (ts.isStringLiteral(node)) embeddedStrings.push(node.text);
      ts.forEachChild(node, collectStrings);
    };
    collectStrings(source);
    expect(embeddedStrings).toContain(displayName);
    expect(embeddedStrings).toContain(`Welcome to ${displayName}`);
    expect(embeddedStrings).toContain(`${displayName} is a free app on FreeAppStore.`);
    expect(app).toContain('appId: "review-notes"');
    expect(app).not.toContain('APPNAME_JS');
    if (!displayName.includes('APPID')) expect(app).not.toContain('APPID');
    if (!displayName.includes('APPNAME')) expect(app).not.toContain('APPNAME');
  });
});

describe('runInit templates (FAS only, #553)', () => {
  it('offers only the app templates', () => {
    expect(ALL_TEMPLATES).toEqual(['standalone', 'connected']);
  });

  it('rejects a game template and points to the FGS CLI', async () => {
    await expect(runInit({ appId: 'asteroids', template: 'game-canvas' as never })).rejects.toThrow(
      /fgs init/,
    );
  });
});
