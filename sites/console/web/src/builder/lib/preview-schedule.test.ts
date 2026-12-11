import { expect, it } from 'vitest';
import { emptyPreview, previewSchedule } from './preview-schedule';
const snapshot = (revision: string) => ({ revision, files: { 'web/src/App.tsx': revision } });
const offer = (revision: string) => ({ type: 'offer' as const, scope: 'A', snapshot: snapshot(revision) });

it('finishes one compile while coalescing rapid writes to the latest snapshot', () => {
  let state = previewSchedule(emptyPreview('A'), offer('first'));
  const first = state.candidate!;
  for (let i = 0; i < 100; i++) state = previewSchedule(state, offer(`update-${i}`));
  expect(state.candidate).toBe(first);
  expect(state.nextId).toBe(1);
  expect(state.queued?.revision).toBe('update-99');
  state = previewSchedule(state, { type: 'running', id: first.id });
  expect(state.displayed).toBe(first);
  expect(state.candidate?.snapshot.revision).toBe('update-99');
  expect(state.queued).toBeNull();
  state = previewSchedule(state, { type: 'error', id: state.candidate!.id, error: 'Incomplete latest source' });
  expect(state.displayed).toBe(first);
  expect(state.failure?.errors).toEqual(['Incomplete latest source']);
});

it('skips an obsolete failed compile and rejects events after a project switch', () => {
  let state = previewSchedule(emptyPreview('A'), offer('first'));
  const first = state.candidate!;
  state = previewSchedule(state, offer('latest'));
  state = previewSchedule(state, { type: 'error', id: first.id, error: 'Old incomplete source' });
  expect(state.failure).toBeNull();
  expect(state.candidate?.snapshot.revision).toBe('latest');
  state = previewSchedule(state, { type: 'offer', scope: 'B', snapshot: snapshot('other-project') });
  const other = state;
  expect(previewSchedule(state, { type: 'running', id: first.id })).toBe(other);
  expect(previewSchedule(state, { type: 'error', id: first.id, error: 'Late error' })).toBe(other);
});

it('retains the displayed frame during an explicit retry, using a fresh attempt', () => {
  let state = previewSchedule(emptyPreview('A'), offer('working'));
  state = previewSchedule(state, { type: 'running', id: state.candidate!.id });
  const displayed = state.displayed!;
  state = previewSchedule(state, { type: 'retry', scope: 'A', snapshot: snapshot('working') });
  expect(state.displayed).toBe(displayed);
  expect(state.candidate?.id).not.toBe(displayed.id);
  state = previewSchedule(state, { type: 'reset', scope: 'A:published' });
  expect(state.displayed).toBeNull();
  expect(state.candidate).toBeNull();
});
