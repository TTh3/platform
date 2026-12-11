/** A shell update is always explicit; open tabs never reload just because a worker activates. */
const guards = new Set<{ check: () => string | null; prepare?: () => boolean }>();
export const UPDATE_GUARDS_CHANGED = 'fas:console-update-guards';

declare global {
  interface Window {
    registerConsoleServiceWorker?: () => Promise<ServiceWorkerRegistration>;
  }
}

export function registerConsoleReloadGuard(check: () => string | null, prepareReload?: () => boolean): () => void {
  const guard = { check, prepare: prepareReload };
  guards.add(guard);
  window.dispatchEvent(new Event(UPDATE_GUARDS_CHANGED));
  return () => { guards.delete(guard); window.dispatchEvent(new Event(UPDATE_GUARDS_CHANGED)); };
}

export function consoleReloadBlockReason(): string | null {
  for (const guard of guards) {
    const reason = guard.check();
    if (reason) return reason;
  }
  return null;
}

export function prepareConsoleReload(): string | null {
  const blocked = consoleReloadBlockReason();
  if (blocked) return blocked;
  for (const guard of guards) {
    if (guard.prepare && !guard.prepare()) return 'Your unsent message could not be saved. Copy it before updating, or try again.';
  }
  return null;
}

/** Activate only the waiting shell worker, never navigate another tab or delete caches. */
export async function activateConsoleUpdate(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.waiting;
  if (!worker || worker.state === 'activated') return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); worker.removeEventListener('statechange', changed); };
    const changed = () => {
      if (worker.state === 'activated') { cleanup(); resolve(); }
      else if (worker.state === 'redundant') { cleanup(); reject(new Error('The update could not activate. Try again.')); }
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error('The update is taking too long. Try again when connected.')); }, 15_000);
    worker.addEventListener('statechange', changed);
    worker.postMessage({ type: 'SKIP_WAITING' });
    changed();
  });
}

export function watchConsoleUpdates(onAvailable: () => void): { registration: Promise<ServiceWorkerRegistration | null>; dispose: () => void } {
  let disposed = false;
  let current: ServiceWorkerRegistration | null = null;
  let installing: ServiceWorker | null = null;
  let initialController: ServiceWorker | null = null;
  let notifiedWorker: ServiceWorker | null = null;
  const hasServiceWorker = 'serviceWorker' in navigator;
  const notify = (worker: ServiceWorker | null) => {
    if (!disposed && worker && worker !== notifiedWorker) { notifiedWorker = worker; onAvailable(); }
  };
  const workerChanged = () => { if (current?.waiting && navigator.serviceWorker.controller) notify(current.waiting); };
  const updateFound = () => {
    installing?.removeEventListener('statechange', workerChanged);
    installing = current?.installing ?? null;
    installing?.addEventListener('statechange', workerChanged);
    workerChanged();
  };
  const controllerChanged = () => {
    if (initialController && navigator.serviceWorker.controller !== initialController) notify(navigator.serviceWorker.controller);
  };
  const check = () => {
    if (disposed || document.visibilityState === 'hidden') return;
    workerChanged();
    void current?.update().catch(() => { /* Offline is not an update failure; retry on focus/online. */ });
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const registration = (async () => {
    if (!hasServiceWorker) return null;
    initialController = navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', controllerChanged);
    try {
      // Loaded synchronously before the app by index.html. Keep one native
      // registration path, shared by startup and update checks.
      if (!window.registerConsoleServiceWorker) return null;
      const result = await window.registerConsoleServiceWorker();
      if (disposed) return null;
      current = result;
      current.addEventListener('updatefound', updateFound);
      updateFound();
      window.addEventListener('focus', check);
      window.addEventListener('online', check);
      document.addEventListener('visibilitychange', check);
      timer = setInterval(check, 60_000);
      check();
      return current;
    } catch { return null; }
  })();
  return { registration, dispose: () => {
    disposed = true;
    clearInterval(timer);
    current?.removeEventListener('updatefound', updateFound);
    installing?.removeEventListener('statechange', workerChanged);
    if (hasServiceWorker) navigator.serviceWorker.removeEventListener('controllerchange', controllerChanged);
    window.removeEventListener('focus', check);
    window.removeEventListener('online', check);
    document.removeEventListener('visibilitychange', check);
  } };
}
