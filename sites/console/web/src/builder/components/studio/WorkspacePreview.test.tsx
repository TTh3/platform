// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspacePreview } from './WorkspacePreview';

const { workspace } = vi.hoisted(() => ({ workspace: vi.fn() }));
vi.mock('../../hooks/useWorkspace', () => ({ useWorkspace: workspace }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('drops a rejected repair from the project already left and enables repair in the new project', async () => {
  vi.useFakeTimers();
  const channels: { port1: { onmessage: ((event: { data: unknown }) => void) | null } }[] = [];
  class Channel {
    port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, start() {}, close() {}, postMessage() {} };
    port2 = { close() {} };
    constructor() { channels.push(this); }
  }
  vi.stubGlobal('MessageChannel', Channel);
  let rejectRepair!: (error: Error) => void;
  const delayed = new Promise<Response>((_resolve, reject) => { rejectRepair = reject; });
  const fetchMock = vi.fn(() => delayed);
  vi.stubGlobal('fetch', fetchMock);
  let project = 'a';
  let active = false;
  workspace.mockImplementation(() => ({
    snapshot: { revision: project.repeat(64), files: { 'web/src/App.tsx': project } },
    origin: `https://preview-${project}.freeappstore.online`,
    cached: false, active, error: null, storageProblem: null, refresh: vi.fn(),
  }));
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const onRepair = vi.fn();
  const onActivityChange = vi.fn();
  const render = () => root.render(<WorkspacePreview accountId="owner" sessionId={project} isStreaming={false} updateSignal={0} liveUrl={null} onRepair={onRepair} onActivityChange={onActivityChange} />);
  const error = async () => {
    const frame = container.querySelector('iframe')!;
    const source = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(frame, 'contentWindow', { value: source, configurable: true });
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source, origin: `https://preview-${project}.freeappstore.online`, data: { type: 'fas-preview-ready' } }));
      channels.at(-1)!.port1.onmessage!({ data: { type: 'error', revision: project.repeat(64), error: `Broken ${project}` } });
    });
  };
  try {
    await act(async () => render());
    await error();
    const repairA = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Ask AI to fix')!;
    await act(async () => repairA.click());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0][1];
    expect(request.signal?.aborted).toBe(false);

    project = 'b';
    await act(async () => render());
    expect(request.signal?.aborted).toBe(true);
    await error();
    await act(async () => channels.at(-1)!.port1.onmessage!({ data: { type: 'running', revision: project.repeat(64) } }));
    rejectRepair(new Error('Old A request failed'));
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    expect(container.textContent).not.toContain('Could not send diagnostics');
    expect(container.textContent).not.toContain('Broken a');
    expect(container.textContent).toContain('Broken b');
    expect(onRepair).not.toHaveBeenCalled();
    const repairB = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Ask AI to fix')!;
    expect(repairB.disabled).toBe(false);
    active = true;
    await act(async () => render());
    expect(onActivityChange).toHaveBeenLastCalledWith(true);
    expect(repairB.disabled).toBe(true);
    active = false;
    await act(async () => render());
    expect(onActivityChange).toHaveBeenLastCalledWith(false);
    expect(repairB.disabled).toBe(false);
  } finally {
    act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
  }
});
