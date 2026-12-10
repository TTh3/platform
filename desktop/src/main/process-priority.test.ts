import { constants } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { backgroundPriority } from './process-priority.js';

describe('native generation scheduling', () => {
  it('requests the lowest priority for its own synthesis process', () => {
    const apply = vi.fn();
    expect(backgroundPriority(apply)).toEqual({ requested: 'low', applied: true });
    expect(apply).toHaveBeenCalledWith(0, constants.priority.PRIORITY_LOW);
  });

  it('reports unsupported priority without preventing generation', () => {
    expect(
      backgroundPriority(() => {
        throw new Error('not supported');
      }),
    ).toEqual({
      requested: 'low',
      applied: false,
      error: 'not supported',
    });
  });
});
