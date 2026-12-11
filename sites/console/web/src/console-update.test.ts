// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateConsoleUpdate, consoleReloadBlockReason, prepareConsoleReload, registerConsoleReloadGuard, watchConsoleUpdates } from './console-update';
import shellRegistration from '../public/register-shell.js?raw';

new Function(shellRegistration)();

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('controlled console shell updates', () => {
  it('registers the actual shipped script at the canonical mount on deep builder paths', async () => {
    const register = vi.fn(async () => ({} as ServiceWorkerRegistration));
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
    for (const [pathname, mount] of [['/app/build/app/a', '/app/'], ['/app', '/app/'], ['/build/app/a', '/'], ['/application', '/']]) {
      vi.stubGlobal('location', { pathname });
      await window.registerConsoleServiceWorker!();
      expect(register).toHaveBeenLastCalledWith(`${mount}sw.js`, { scope: mount, updateViaCache: 'none' });
    }
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('blocks busy work before persisting or reloading, and blocks a failed draft save', () => {
    const persist = vi.fn(() => true);
    let busy = true;
    const unregister = registerConsoleReloadGuard(() => busy ? 'Wait for the build to finish.' : null, persist);
    expect(prepareConsoleReload()).toContain('build');
    expect(persist).not.toHaveBeenCalled();
    busy = false;
    expect(prepareConsoleReload()).toBeNull();
    expect(persist).toHaveBeenCalledOnce();
    unregister();
    const remove = registerConsoleReloadGuard(() => null, () => false);
    expect(prepareConsoleReload()).toContain('could not be saved');
    remove();
    expect(consoleReloadBlockReason()).toBeNull();
  });

  it('activates only on explicit request and waits for the waiting worker', async () => {
    const worker = Object.assign(new EventTarget(), { state: 'installed', postMessage: vi.fn() });
    const registration = { waiting: worker } as unknown as ServiceWorkerRegistration;
    const applying = activateConsoleUpdate(registration);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    worker.state = 'activated'; worker.dispatchEvent(new Event('statechange'));
    await applying;
  });

  it('checks updates periodically and after focus without reloading tabs or re-prompting the same worker', async () => {
    vi.useFakeTimers();
    const old = Object.assign(new EventTarget(), { state: 'activated' });
    const next = Object.assign(new EventTarget(), { state: 'installed', postMessage: vi.fn() });
    const registration = Object.assign(new EventTarget(), { waiting: next, installing: next, update: vi.fn(async () => {}) });
    const container = Object.assign(new EventTarget(), { controller: old, register: vi.fn(async () => registration) });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
    const available = vi.fn();
    const updates = watchConsoleUpdates(available);
    await updates.registration;
    expect(container.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
    expect(available).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(60_000);
    expect(registration.update.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(available).toHaveBeenCalledOnce();
    expect(next.postMessage).not.toHaveBeenCalled();
    // New workers may claim clients immediately, but the running shell only
    // offers the update. Navigation stays under the user's control.
    container.controller = Object.assign(new EventTarget(), { state: 'activated' });
    container.dispatchEvent(new Event('controllerchange'));
    expect(available).toHaveBeenCalledTimes(2);
    container.dispatchEvent(new Event('controllerchange'));
    expect(available).toHaveBeenCalledTimes(2);
    expect(next.postMessage).not.toHaveBeenCalled();
    updates.dispose();
    const checks = registration.update.mock.calls.length;
    window.dispatchEvent(new Event('focus')); vi.advanceTimersByTime(60_000);
    expect(registration.update).toHaveBeenCalledTimes(checks);
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });
});
