// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspacePreview } from './WorkspacePreview';
import type { PreviewAttempt } from '../../lib/preview-schedule';

const { current, frames, mounted, disposed } = vi.hoisted(() => ({
  current: { revision: 'a', origin: 'https://preview-project.freeappstore.online' },
  frames: new Map<string, { attempt: PreviewAttempt; onRunning: (id: string) => void; onError: (id: string, error: string) => void }>(),
  mounted: vi.fn(), disposed: vi.fn(),
}));
vi.mock('../../hooks/useWorkspace', () => ({ useWorkspace: () => ({
  snapshot: { revision: current.revision.repeat(64), files: { 'web/src/App.tsx': current.revision } },
  origin: current.origin, active: true, cached: false, error: null, storageProblem: null, refresh: vi.fn(),
}) }));
vi.mock('./PreviewFrame', () => ({ PreviewFrame: (props: { attempt: PreviewAttempt; visible: boolean; onRunning: (id: string) => void; onError: (id: string, error: string) => void }) => {
  frames.set(props.attempt.id, props);
  useEffect(() => { mounted(props.attempt.id); return () => { disposed(props.attempt.id); }; }, []);
  return <iframe data-attempt={props.attempt.id} aria-hidden={!props.visible} title={props.visible ? 'Draft preview' : 'Preparing draft preview'} />;
} }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('lets a slow compile finish, skips intermediate writes and preserves the working frame on failure', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const render = () => root.render(<WorkspacePreview accountId="owner" sessionId="project" isStreaming={true} updateSignal={0} liveUrl="https://published.freeappstore.online" onRepair={vi.fn()} />);
  try {
    await act(async () => render());
    const first = container.querySelector('iframe')!;
    const firstId = first.dataset.attempt!;
    current.revision = 'b'; await act(async () => render());
    current.revision = 'c'; await act(async () => render());
    expect(container.querySelectorAll('iframe')).toHaveLength(1);
    expect(container.querySelector('iframe')).toBe(first);
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(disposed).not.toHaveBeenCalled();

    await act(async () => frames.get(firstId)!.onRunning(firstId));
    expect(first.getAttribute('aria-hidden')).toBe('false');
    expect(container.querySelectorAll('iframe')).toHaveLength(2);
    const latest = [...frames.values()].find((frame) => frame.attempt.snapshot.revision === 'c'.repeat(64))!;
    expect([...frames.values()].some((frame) => frame.attempt.snapshot.revision === 'b'.repeat(64))).toBe(false);
    expect(container.textContent).toContain('Updating preview');
    await act(async () => latest.onError(latest.attempt.id, 'Latest incomplete source'));
    expect(container.querySelectorAll('iframe')).toHaveLength(1);
    expect(container.querySelector('iframe')).toBe(first);
    expect(container.textContent).toContain('Your previous preview is still available');
    expect(container.textContent).toContain('Latest incomplete source');

    const retry = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Retry')!;
    await act(async () => retry.click());
    const retryAttempt = [...frames.values()].at(-1)!;
    expect(retryAttempt.attempt.id).not.toBe(latest.attempt.id);
    expect(container.querySelectorAll('iframe')).toHaveLength(2);
    expect(container.contains(first)).toBe(true);
    await act(async () => retryAttempt.onRunning(retryAttempt.attempt.id));
    expect(container.querySelectorAll('iframe')).toHaveLength(1);
    expect(container.contains(first)).toBe(false);
    expect(container.querySelector('iframe')!.dataset.attempt).toBe(retryAttempt.attempt.id);

    const published = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Published')!;
    await act(async () => published.click());
    expect(container.querySelector('iframe')!.title).toBe('Published app');
    await act(async () => retryAttempt.onError(retryAttempt.attempt.id, 'Disposed frame error'));
    expect(container.textContent).not.toContain('Disposed frame error');
  } finally {
    act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
  }
});
