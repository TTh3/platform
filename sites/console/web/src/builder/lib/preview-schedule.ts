import type { WorkspaceSnapshot } from './workspace';

export interface PreviewAttempt { id: string; snapshot: WorkspaceSnapshot }
export interface PreviewFailure { attempt: PreviewAttempt; errors: string[] }
export interface PreviewSchedule {
  scope: string;
  nextId: number;
  latest: WorkspaceSnapshot | null;
  displayed: PreviewAttempt | null;
  candidate: PreviewAttempt | null;
  queued: WorkspaceSnapshot | null;
  failure: PreviewFailure | null;
}
export type PreviewAction =
  | { type: 'reset'; scope: string }
  | { type: 'offer'; scope: string; snapshot: WorkspaceSnapshot }
  | { type: 'retry'; scope: string; snapshot: WorkspaceSnapshot }
  | { type: 'running'; id: string }
  | { type: 'error'; id: string; error: string };

export function emptyPreview(scope: string, nextId = 0): PreviewSchedule {
  return { scope, nextId, latest: null, displayed: null, candidate: null, queued: null, failure: null };
}
function begin(state: PreviewSchedule, snapshot: WorkspaceSnapshot): PreviewSchedule {
  const nextId = state.nextId + 1;
  return { ...state, nextId, candidate: { id: `${state.scope}:${nextId}`, snapshot }, queued: null, failure: null };
}

/** One compile at a time. Intermediate source offers replace the pending snapshot. */
export function previewSchedule(state: PreviewSchedule, action: PreviewAction): PreviewSchedule {
  if (action.type === 'reset') return state.scope === action.scope ? state : emptyPreview(action.scope, state.nextId);
  if (action.type === 'offer' || action.type === 'retry') {
    const scoped = state.scope === action.scope ? state : emptyPreview(action.scope, state.nextId);
    const next = { ...scoped, latest: action.snapshot };
    if (action.type === 'retry') return begin(next, action.snapshot);
    if (next.candidate) return { ...next, queued: next.candidate.snapshot.revision === action.snapshot.revision ? null : action.snapshot, failure: null };
    if (next.displayed?.snapshot.revision === action.snapshot.revision || next.failure?.attempt.snapshot.revision === action.snapshot.revision) return next;
    return begin(next, action.snapshot);
  }
  if (action.type === 'running') {
    if (state.candidate?.id !== action.id) return state;
    const next = { ...state, displayed: state.candidate, candidate: null, failure: null };
    return state.queued ? begin(next, state.queued) : next;
  }
  const attempt = state.candidate?.id === action.id ? state.candidate : state.displayed?.id === action.id ? state.displayed : null;
  if (!attempt) return state; // A disposed frame cannot change the current project.
  if (state.candidate?.id === action.id && state.queued) return begin({ ...state, candidate: null }, state.queued);
  if (attempt.snapshot.revision !== state.latest?.revision) return state;
  const errors = [...new Set([...(state.failure && state.failure.attempt.id === action.id ? state.failure.errors : []), action.error.slice(0, 2000)])].slice(-5);
  return { ...state, candidate: state.candidate?.id === action.id ? null : state.candidate, failure: { attempt, errors } };
}
