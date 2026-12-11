// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readBuilderDraft, saveBuilderDraft, useBuilderDraftInput } from './useBuilderDraftInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let input: ReturnType<typeof useBuilderDraftInput>;
function Probe({ account, project }: { account: string; project: string }) { input = useBuilderDraftInput(account, project); return <textarea value={input[0]} readOnly />; }
beforeEach(() => { sessionStorage.clear(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('saves unsent text synchronously, restores it after remount, and isolates accounts/projects', async () => {
  await act(async () => root.render(<Probe account="owner" project="A" />));
  act(() => input[1]('Unsent Chinese dictionary request'));
  expect(readBuilderDraft('owner', 'A')).toBe('Unsent Chinese dictionary request');
  await act(async () => root.render(<Probe account="owner" project="B" />));
  expect(input[0]).toBe('');
  act(() => input[1]('Different draft'));
  await act(async () => root.render(<Probe account="owner" project="A" />));
  expect(input[0]).toBe('Unsent Chinese dictionary request');
  await act(async () => root.render(<Probe account="other" project="A" />));
  expect(input[0]).toBe('');
  expect(readBuilderDraft('owner', 'B')).toBe('Different draft');
});

it('removes a sent/cleared input and reports storage failure instead of promising recovery', () => {
  expect(saveBuilderDraft('owner', 'A', 'draft')).toBe(true);
  expect(saveBuilderDraft('owner', 'A', '')).toBe(true);
  expect(readBuilderDraft('owner', 'A')).toBe('');
  vi.stubGlobal('sessionStorage', { setItem: () => { throw new Error('storage blocked'); } });
  expect(saveBuilderDraft('owner', 'A', 'cannot lose this')).toBe(false);
});
