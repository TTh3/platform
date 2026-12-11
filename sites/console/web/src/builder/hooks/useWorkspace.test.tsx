// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkspace } from './useWorkspace';
import { readDraft, saveDraft } from '../lib/workspace';

vi.mock('../lib/workspace', async (original) => ({
  ...await original<object>(),
  readDraft: vi.fn(async () => null),
  saveDraft: vi.fn(async () => {}),
  workspaceOrigin: vi.fn(async (_account: string, project: string) => `https://preview-${project}.freeappstore.online`),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let result: ReturnType<typeof useWorkspace>;
const snapshot = (revision: string) => ({ revision: revision.repeat(64), files: { 'web/src/App.tsx': revision } });
const json = (body: unknown) => new Response(JSON.stringify(body));
function Probe({ project }: { project: string }) { result = useWorkspace('owner', project, false, 0); return null; }
const flush = async () => { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); }); };
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(readDraft).mockResolvedValue(null);
  vi.mocked(saveDraft).mockClear();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('does not overwrite the selected project with a late previous-project snapshot', async () => {
  let resolveA!: (response: Response) => void;
  const slowA = new Promise<Response>((resolve) => { resolveA = resolve; });
  vi.stubGlobal('fetch', vi.fn((url: string) => url.includes('/A/') ? slowA : Promise.resolve(json(snapshot('b')))));
  await act(async () => root.render(<Probe project="A" />));
  act(() => vi.advanceTimersByTime(151)); await flush();
  await act(async () => root.render(<Probe project="B" />));
  act(() => vi.advanceTimersByTime(151)); await flush();
  expect(result.snapshot?.revision).toBe('b'.repeat(64));
  resolveA(json(snapshot('a'))); await flush();
  expect(result.snapshot?.revision).toBe('b'.repeat(64));
  expect(vi.mocked(saveDraft).mock.calls.map(([key]) => key)).toEqual(['owner:B']);
});

it('recovers the last draft when the server is unavailable and labels it as recovered', async () => {
  vi.mocked(readDraft).mockResolvedValue(snapshot('a'));
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Offline'); }));
  await act(async () => root.render(<Probe project="A" />)); await flush();
  act(() => vi.advanceTimersByTime(151)); await flush();
  expect(result.snapshot?.revision).toBe('a'.repeat(64));
  expect(result.cached).toBe(true);
  expect(result.error).toBe('Offline');
});

it('keeps preview updates running after reopening an active server build', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ ...snapshot('a'), active: true })).mockResolvedValue(json({ ...snapshot('b'), active: false }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<Probe project="A" />));
  act(() => vi.advanceTimersByTime(151)); await flush();
  expect(result.snapshot?.revision).toBe('a'.repeat(64));
  act(() => vi.advanceTimersByTime(2001)); await flush();
  expect(result.snapshot?.revision).toBe('b'.repeat(64));
  expect(fetch).toHaveBeenCalledTimes(2);
  act(() => vi.advanceTimersByTime(4000)); await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('retains known server activity across a refresh failure and retries until the build finishes', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(json({ ...snapshot('a'), active: true }))
    .mockRejectedValueOnce(new Error('Temporary disconnect'))
    .mockResolvedValue(json({ ...snapshot('b'), active: false }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<Probe project="A" />));
  act(() => vi.advanceTimersByTime(151)); await flush();
  expect(result.active).toBe(true);
  act(() => result.refresh());
  act(() => vi.advanceTimersByTime(151)); await flush();
  expect(result.error).toBe('Temporary disconnect');
  act(() => vi.advanceTimersByTime(2001)); await flush();
  expect(result.snapshot?.revision).toBe('b'.repeat(64));
  expect(result.active).toBe(false);
  expect(result.error).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('stops background polling when the account is no longer authorized', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ ...snapshot('a'), active: true }))
    .mockResolvedValue(new Response('Unauthorized', { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<Probe project="A" />));
  act(() => vi.advanceTimersByTime(151)); await flush();
  act(() => vi.advanceTimersByTime(2001)); await flush();
  expect(result.error).toContain('Sign in again');
  act(() => vi.advanceTimersByTime(10000)); await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('does not rewrite unchanged source into IndexedDB on every active-build poll', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ ...snapshot('a'), active: true }))
    .mockResolvedValue(json({ ...snapshot('a'), active: false }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<Probe project="A" />));
  act(() => vi.advanceTimersByTime(151)); await flush();
  act(() => vi.advanceTimersByTime(2001)); await flush();
  expect(result.active).toBe(false);
  expect(vi.mocked(saveDraft)).toHaveBeenCalledTimes(1);
});
