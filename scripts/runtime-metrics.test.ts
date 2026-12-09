import { describe, expect, it } from 'vitest';
import { assessRuntimeAttribution } from './runtime/metrics.mjs';

const ids = [
  '11111111111111111111111111111111',
  '22222222222222222222222222222222',
  '33333333333333333333333333333333',
];
const rows = (values: unknown[], field = 'namespaceId') =>
  values.map((value) => ({ dimensions: { [field]: value }, sum: { duration: 1 } }));
describe('runtime billing attribution completeness', () => {
  it('rejects nonempty DO sums covering only two of three used namespaces', () => {
    expect(
      assessRuntimeAttribution({ scope: 'object', rows: rows(ids.slice(0, 2)), resourceIds: ids }),
    ).toMatchObject({ complete: false, missing: [ids[2]], observed: ids.slice(0, 2) });
  });
  it('accepts complete normalized namespace coverage, including KV UUID spelling', () => {
    expect(
      assessRuntimeAttribution({ scope: 'object', rows: rows(ids), resourceIds: ids }).complete,
    ).toBe(true);
    expect(
      assessRuntimeAttribution({
        scope: 'kv',
        rows: rows(['11111111-1111-1111-1111-111111111111']),
        resourceIds: [ids[0]],
      }).complete,
    ).toBe(true);
  });
  it('rejects foreign, unknown, malformed or absent resource identities instead of guessing zero', () => {
    for (const input of [
      rows([...ids, '44444444444444444444444444444444']),
      rows([...ids, '__unknown__']),
      rows([...ids, undefined]),
      rows(['1111-1111111111111111111111111111', ...ids.slice(1)]),
      [],
      null,
    ])
      expect(
        assessRuntimeAttribution({ scope: 'object', rows: input, resourceIds: ids }).complete,
      ).toBe(false);
    expect(
      assessRuntimeAttribution({ scope: 'object', rows: rows(ids), resourceIds: [] }).complete,
    ).toBe(false);
  });
  it('requires both exact isolated Worker names and rejects attribution caveats even with numeric sums', () => {
    const names = ['canary-api', 'canary-mcp'];
    expect(
      assessRuntimeAttribution({
        scope: 'worker',
        rows: rows(names, 'scriptName'),
        resourceIds: names,
      }).complete,
    ).toBe(true);
    expect(
      assessRuntimeAttribution({
        scope: 'worker',
        rows: rows(['__unknown__'], 'scriptName'),
        resourceIds: names,
      }).complete,
    ).toBe(false);
    expect(
      assessRuntimeAttribution({
        scope: 'worker',
        rows: rows(names.slice(0, 1), 'scriptName'),
        resourceIds: names,
      }).complete,
    ).toBe(false);
    expect(
      assessRuntimeAttribution({
        scope: 'worker',
        rows: rows(names, 'scriptName'),
        resourceIds: names,
        attributionCaveat: true,
      }).complete,
    ).toBe(false);
  });
});
