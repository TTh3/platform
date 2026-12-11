// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConsoleUpdateNotice } from './ConsoleUpdateNotice';
import { registerConsoleReloadGuard } from './console-update';
import shellRegistration from '../public/register-shell.js?raw';

new Function(shellRegistration)();

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let node: HTMLDivElement;
let worker: EventTarget & { state: string; postMessage: ReturnType<typeof vi.fn> };
let reload: ReturnType<typeof vi.fn>;
const cleanups: Array<() => void> = [];
beforeEach(() => {
  worker = Object.assign(new EventTarget(), { state: 'installed', postMessage: vi.fn() });
  const registration = Object.assign(new EventTarget(), { waiting: worker, update: vi.fn(async () => {}) });
  const container = Object.assign(new EventTarget(), { controller: {}, register: vi.fn(async () => registration) });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
  reload = vi.fn(); vi.stubGlobal('location', { pathname: '/app/build/app/fixture', reload });
  node = document.createElement('div'); document.body.append(node); root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); for (const cleanup of cleanups.splice(0)) cleanup(); node.remove(); delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker; vi.unstubAllGlobals(); });

it('offers a pending shell update without automatic reload, and disables it while a build runs', async () => {
  const unregister = registerConsoleReloadGuard(() => 'Wait for the build to finish.'); cleanups.push(unregister);
  await act(async () => root.render(<ConsoleUpdateNotice />));
  expect(node.textContent).toContain('A newer builder is ready');
  expect((node.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  expect(worker.postMessage).not.toHaveBeenCalled();
  act(() => unregister());
  expect((node.querySelector('button') as HTMLButtonElement).disabled).toBe(false);
});

it('saves the draft before activation and rechecks safety before the explicit reload', async () => {
  const save = vi.fn(() => true);
  cleanups.push(registerConsoleReloadGuard(() => null, save));
  await act(async () => root.render(<ConsoleUpdateNotice />));
  await act(async () => { (node.querySelector('button') as HTMLButtonElement).click(); });
  expect(save).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  expect(reload).not.toHaveBeenCalled();
  await act(async () => { worker.state = 'activated'; worker.dispatchEvent(new Event('statechange')); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledOnce();
});

it('leaves the page intact if draft persistence fails', async () => {
  cleanups.push(registerConsoleReloadGuard(() => null, () => false));
  await act(async () => root.render(<ConsoleUpdateNotice />));
  await act(async () => { (node.querySelector('button') as HTMLButtonElement).click(); });
  expect(node.textContent).toContain('could not be saved');
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});
