import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('the public translation importer rejects unlicensed/non-direct content in offline fixtures', () => {
  const output = execFileSync('python3', ['scripts/import-public-translations.py', '--self-test'], {
    encoding: 'utf8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  expect(output).not.toContain('FAILED');
});
