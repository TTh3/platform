import { useCallback, useEffect, useRef, useState } from 'react';
import { AGENT_URL, authHeaders } from '../lib/api';
import { readDraft, saveDraft, validSnapshot, workspaceOrigin, type WorkspaceSnapshot } from '../lib/workspace';

export function useWorkspace(accountId: string | null, sessionId: string | null, isStreaming: boolean, updateSignal: number) {
  const key = accountId && sessionId ? `${accountId}:${sessionId}` : null;
  const [state, setState] = useState<{ key: string; snapshot: WorkspaceSnapshot; cached: boolean } | null>(null);
  const [originState, setOrigin] = useState<{ key: string; origin: string } | null>(null);
  const [problem, setProblem] = useState<{ key: string; error: string } | null>(null);
  const [storageProblem, setStorageProblem] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const activeRef = useRef(key);
  activeRef.current = key;
  const sequence = useRef(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    if (!key || !accountId || !sessionId) return;
    let cancelled = false;
    setStorageProblem(null);
    const beforeLoad = sequence.current;
    workspaceOrigin(accountId, sessionId).then((origin) => {
      if (!cancelled) setOrigin({ key, origin });
    }).catch(() => { if (!cancelled) setProblem({ key, error: 'This browser cannot start an isolated preview. Open the published app instead.' }); });
    readDraft(key).then((snapshot) => {
      if (!cancelled && snapshot && sequence.current === beforeLoad) setState({ key, snapshot, cached: true });
    }).catch(() => { if (!cancelled) setStorageProblem('Draft recovery is unavailable in this browser. Keep this tab open until your changes are saved.'); });
    return () => { cancelled = true; };
  }, [key, accountId, sessionId]);

  useEffect(() => {
    if (!key || !sessionId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let active = false;
    const fetchSnapshot = async () => {
      try {
        const response = await fetch(`${AGENT_URL}/session/${sessionId}/workspace`, { headers: authHeaders(), signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Sign in again to load this workspace.' : `Could not load the workspace (HTTP ${response.status}).`);
        const snapshot: unknown = await response.json();
        if (!validSnapshot(snapshot)) throw new Error('The workspace returned an incomplete snapshot. Retry after the current change finishes.');
        if (controller.signal.aborted || activeRef.current !== key) return;
        active = snapshot.active === true;
        sequence.current++;
        setState((previous) => previous?.key === key && previous.snapshot.revision === snapshot.revision && previous.snapshot.active === snapshot.active && !previous.cached ? previous : { key, snapshot, cached: false });
        setProblem(null);
        saveDraft(key, snapshot).catch(() => { if (activeRef.current === key) setStorageProblem('Draft recovery could not be saved on this device. The server still has your latest files.'); });
      } catch (error) {
        if (!controller.signal.aborted && activeRef.current === key) setProblem({ key, error: error instanceof Error ? error.message : 'Could not load the workspace.' });
      } finally {
        if ((isStreaming || active) && !controller.signal.aborted) timer = setTimeout(fetchSnapshot, 2000);
      }
    };
    // Coalesce tool events, keeping at most one snapshot fetch in flight.
    timer = setTimeout(fetchSnapshot, 150);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [key, sessionId, isStreaming, updateSignal, reload]);

  return {
    snapshot: state?.key === key ? state.snapshot : null,
    cached: state?.key === key ? state.cached : false,
    origin: originState?.key === key ? originState.origin : null,
    error: problem?.key === key ? problem.error : null,
    storageProblem,
    refresh,
  };
}
