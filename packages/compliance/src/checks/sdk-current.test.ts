import { describe, expect, it } from 'vitest';
import { mapFileSource } from '../lib/file-source.js';
import { checkSdkCurrent, rangeAdmits } from './sdk-current.js';

const app = (spec: string, path = 'web/package.json') =>
  mapFileSource(new Map([[path, JSON.stringify({ dependencies: { '@freeappstore/sdk': spec } })]]));

describe('rangeAdmits', () => {
  it.each([
    ['^0.20.0', '0.21.3', false],
    ['^0.21.0', '0.21.3', true],
    ['^0.3.0', '0.21.0', false],
    ['~0.21.0', '0.21.3', true],
    ['~0.20.1', '0.21.3', false],
    ['^1.2.0', '1.9.0', true],
    ['0.21.0', '0.21.3', false],
    ['>=0.20.0', '0.21.3', true],
    ['*', '0.21.3', true],
    ['workspace:*', '0.21.3', null],
  ])('%s vs %s', (range, latest, expected) => {
    expect(rangeAdmits(range, latest)).toBe(expected);
  });
});

describe('checkSdkCurrent', () => {
  it('warns on an old minor with update advice', async () => {
    const r = await checkSdkCurrent(app('^0.20.0'), '0.21.3');
    expect(r.status).toBe('warn');
    expect(r.suggestions?.join(' ')).toMatch(/never crosses a minor/);
  });
  it('reads the root package.json too', async () => {
    expect((await checkSdkCurrent(app('^0.3.0', 'package.json'), '0.21.0')).status).toBe('warn');
  });
  it('passes when current', async () => {
    expect((await checkSdkCurrent(app('^0.21.0'), '0.21.3')).status).toBe('pass');
  });
  it('skips with a note offline', async () => {
    const r = await checkSdkCurrent(app('^0.3.0'), null);
    expect(r.status).toBe('pass');
    expect(r.detail).toMatch(/offline/);
  });
  it('passes without an SDK dependency or workspace range', async () => {
    expect((await checkSdkCurrent(mapFileSource(new Map()), '0.21.0')).status).toBe('pass');
    expect((await checkSdkCurrent(app('workspace:*'), '0.21.0')).status).toBe('pass');
  });
});
