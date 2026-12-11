import { useEffect, useRef, useState } from 'react';
import { activateConsoleUpdate, consoleReloadBlockReason, prepareConsoleReload, UPDATE_GUARDS_CHANGED, watchConsoleUpdates } from './console-update';

export function ConsoleUpdateNotice() {
  const [available, setAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const registration = useRef<Promise<ServiceWorkerRegistration | null>>(Promise.resolve(null));

  useEffect(() => {
    const updates = watchConsoleUpdates(() => { setAvailable(true); setDismissed(false); });
    registration.current = updates.registration;
    const guardChanged = () => setReason(consoleReloadBlockReason());
    window.addEventListener(UPDATE_GUARDS_CHANGED, guardChanged);
    guardChanged();
    return () => { updates.dispose(); window.removeEventListener(UPDATE_GUARDS_CHANGED, guardChanged); };
  }, []);

  if (!available || dismissed) return null;
  return <section aria-label="App update" role="status" className="fixed top-16 left-3 right-3 z-[200] mx-auto max-w-xl rounded-xl border border-line bg-panel p-3 text-ink shadow-lg">
    <p className="text-sm font-semibold">A newer builder is ready.</p>
    <p className="mt-1 text-xs text-muted">Update this tab to get the latest preview and fixes. Your unsent message and selected project will be kept.</p>
    {reason && <p className="mt-1 text-xs text-muted">{reason}</p>}
    {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
    <div className="mt-2 flex gap-2">
      <button type="button" disabled={applying || !!reason} className="rounded-control-sm border-0 bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={async () => {
        const blocked = prepareConsoleReload();
        if (blocked) { setError(blocked); return; }
        setApplying(true); setError(null);
        try {
          const current = await registration.current;
          if (!current) throw new Error('The update is not available yet. Try again when connected.');
          await activateConsoleUpdate(current);
          const changed = prepareConsoleReload();
          if (changed) { setError(changed); return; }
          location.reload();
        } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not apply the update. Try again.'); }
        finally { setApplying(false); }
      }}>{applying ? 'Updating…' : 'Update this tab'}</button>
      <button type="button" onClick={() => setDismissed(true)} className="rounded-control-sm border border-line bg-transparent px-3 py-2 text-sm text-ink">Later</button>
    </div>
  </section>;
}
