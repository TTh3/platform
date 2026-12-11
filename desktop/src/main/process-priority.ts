import { constants, setPriority } from 'node:os';

export interface BackgroundPriority {
  requested: 'low';
  applied: boolean;
  error?: string;
}

/** Lower only the synthesis child, before it loads a model or starts inference threads.
 * OS scheduling is best effort, not a CPU ceiling. Never fail generation if it is unavailable. */
export function backgroundPriority(apply: typeof setPriority = setPriority): BackgroundPriority {
  try {
    apply(0, constants.priority.PRIORITY_LOW);
    return { requested: 'low', applied: true };
  } catch (error) {
    return {
      requested: 'low',
      applied: false,
      error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
    };
  }
}
