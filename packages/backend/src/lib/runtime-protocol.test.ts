import { describe, expect, it } from 'vitest';
import {
  RUNTIME_LIMITS,
  type RuntimeSchema,
  runtimeJsonBytes,
  validateRuntimeArgs,
  validateRuntimeSchema,
  validateRuntimeTools,
} from '../../../sdk/src/runtime-protocol.js';

const schema: RuntimeSchema = {
  type: 'object',
  properties: {
    item: { type: 'string', minLength: 1, maxLength: 20 },
    quantity: { type: 'integer', minimum: 0, maximum: 10 },
    tags: { type: 'array', items: { type: 'string', enum: ['cold', 'dry'] }, maxItems: 2 },
  },
  required: ['item'],
  additionalProperties: false,
};
describe('hosted tool schema validation', () => {
  it('checks all declared object/scalar/array constraints and denies foreign properties', () => {
    expect(validateRuntimeArgs(schema, { item: 'milk', quantity: 2, tags: ['cold'] })).toBe(true);
    for (const args of [
      {},
      { item: '' },
      { item: 'a'.repeat(21) },
      { item: 'milk', quantity: 2.5 },
      { item: 'milk', quantity: -1 },
      { item: 'milk', quantity: 11 },
      { item: 'milk', tags: ['wrong'] },
      { item: 'milk', tags: ['cold', 'cold', 'dry'] },
      { item: 'milk', extra: true },
      JSON.parse('{"item":"milk","__proto__":{"bad":true}}'),
    ])
      expect(validateRuntimeArgs(schema, args)).toBe(false);
  });
  it('fails closed on unsupported or malformed schemas, inherited names, references and deep recursion', () => {
    for (const value of [
      null,
      [],
      { type: 'constructor' },
      { type: 'toString' },
      { type: ['object', 'null'] },
      { type: 'object', $ref: '#' },
      { type: 'string', pattern: '.*' },
      { type: 'array' },
      { type: 'string', maxLength: -1 },
      { type: 'number', minimum: 10, maximum: 1 },
      { type: 'object', required: ['missing'] },
      { type: 'number', enum: [Infinity] },
      { type: 'object', properties: JSON.parse('{"constructor":{"type":"string"}}') },
    ])
      expect(validateRuntimeSchema(value)).toBe(false);
    let deep: RuntimeSchema = { type: 'string' };
    for (let i = 0; i < 12; i++) deep = { type: 'array', items: deep };
    expect(validateRuntimeSchema(deep)).toBe(false);
  });
  it('bounds metadata, args, duplicated tools and unsafe flags', () => {
    const tool = {
      name: 'read',
      description: 'Read data',
      inputSchema: schema,
      readOnly: true,
      destructive: false,
    };
    expect(validateRuntimeTools([tool])).toBe(true);
    expect(validateRuntimeTools([tool, tool])).toBe(false);
    expect(validateRuntimeTools([{ ...tool, destructive: true }])).toBe(false);
    expect(validateRuntimeTools([{ ...tool, handler: 'forbidden' }])).toBe(false);
    expect(
      validateRuntimeArgs({ type: 'object' }, { text: 'x'.repeat(RUNTIME_LIMITS.maxArgsBytes) }),
    ).toBe(false);
    expect(runtimeJsonBytes({ text: '漢' })).toBeGreaterThan(JSON.stringify({ text: '漢' }).length);
    expect(runtimeJsonBytes(undefined)).toBe(Infinity);
  });
});
