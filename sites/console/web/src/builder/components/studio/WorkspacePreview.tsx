import { useEffect, useReducer, useRef, useState } from 'react';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AGENT_URL, authHeaders } from '../../lib/api';
import { emptyPreview, previewSchedule } from '../../lib/preview-schedule';
import { PreviewFrame } from './PreviewFrame';

interface Props {
  accountId: string;
  sessionId: string | null;
  isStreaming: boolean;
  updateSignal: number;
  liveUrl: string | null;
  onRepair: () => void;
  onActivityChange?: (active: boolean) => void;
}

export function WorkspacePreview({ accountId, sessionId, isStreaming, updateSignal, liveUrl, onRepair, onActivityChange }: Props) {
  const workspace = useWorkspace(accountId, sessionId, isStreaming, updateSignal);
  const [mode, setMode] = useState<'draft' | 'live'>('draft');
  const [restart, setRestart] = useState(0);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [frameStatus, setFrameStatus] = useState<{ id: string; message: string } | null>(null);
  const [schedule, dispatch] = useReducer(previewSchedule, '', emptyPreview);
  const snapshot = workspace.snapshot;
  const revision = snapshot?.revision;
  const scope = `${accountId}:${sessionId}:${workspace.origin}:${mode}`;
  const current = schedule.scope === scope ? schedule : null;
  const failure = current?.failure && current.failure.attempt.snapshot.revision === revision ? current.failure : null;
  const errors = failure?.errors ?? [];
  const repairScope = useRef('');
  const repairRequest = useRef<AbortController | null>(null);
  repairScope.current = `${scope}:${revision}:${failure?.attempt.id}`;

  useEffect(() => { onActivityChange?.(workspace.active); }, [workspace.active, onActivityChange]);
  useEffect(() => () => onActivityChange?.(false), [onActivityChange]);
  useEffect(() => { setMode('draft'); }, [accountId, sessionId]);
  useEffect(() => {
    if (mode !== 'draft' || !snapshot || !workspace.origin) dispatch({ type: 'reset', scope });
    else dispatch({ type: 'offer', scope, snapshot });
  }, [scope, revision]);

  useEffect(() => {
    setRepairing(false);
    setRepairError(null);
    return () => { repairRequest.current?.abort(); repairRequest.current = null; };
  }, [scope, revision, failure?.attempt.id]);

  // Intermediate compiles may legitimately trail the latest saved revision.
  // Report only failures/success for the latest source, never an obsolete draft.
  const complete = current && current.displayed?.snapshot.revision === revision && !current.candidate;
  const diagnostics = failure ? errors : complete ? [] : null;
  const diagnosticKey = JSON.stringify(diagnostics);
  useEffect(() => {
    if (!sessionId || !revision || diagnostics === null || workspace.cached || mode !== 'draft') return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`${AGENT_URL}/session/${sessionId}/workspace`, {
        method: 'POST', headers: authHeaders(), signal: controller.signal,
        body: JSON.stringify({ revision, errors: diagnostics }),
      }).catch(() => {});
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [sessionId, revision, diagnosticKey, workspace.cached, mode]);

  const displayed = current?.displayed;
  const candidate = current?.candidate;
  const frames = [displayed, candidate].filter((attempt) => attempt !== null && attempt !== undefined);
  const compilingMessage = frameStatus?.id === candidate?.id ? frameStatus?.message : null;
  const status = mode === 'live' ? 'Published app' : failure ? 'Preview needs attention'
    : candidate ? `${displayed ? 'Updating preview' : 'Preparing first preview'}${compilingMessage ? ` · ${compilingMessage}` : '…'}`
    : displayed ? 'Draft preview' : workspace.cached ? 'Recovered draft' : 'Loading workspace…';

  return <div className="flex flex-1 min-h-0 flex-col bg-(--paper-deep)">
    <div className="flex shrink-0 items-center gap-2 px-3 py-2 border-b border-line text-xs bg-panel">
      <button type="button" onClick={() => setMode('draft')} aria-pressed={mode === 'draft'} className={`px-2 py-1 rounded-control-sm border border-line ${mode === 'draft' ? 'bg-accent text-white' : 'bg-transparent text-ink'}`}>Draft</button>
      {liveUrl && <button type="button" onClick={() => setMode('live')} aria-pressed={mode === 'live'} className={`px-2 py-1 rounded-control-sm border border-line ${mode === 'live' ? 'bg-accent text-white' : 'bg-transparent text-ink'}`}>Published</button>}
      <span role="status" className="min-w-0 flex-1 truncate text-muted">{status}</span>
      {mode === 'draft' && <details className="relative shrink-0">
        <summary aria-label="About the draft preview" title="About the draft preview" className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-full border border-line bg-transparent font-semibold text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden"><span aria-hidden="true">i</span></summary>
        <p className="absolute right-0 top-full z-20 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-control-sm border border-line bg-panel p-3 text-xs text-ink shadow-lg">Draft changes appear before publishing. Preview data stays separate. Test sign-in and installation in the published app.</p>
      </details>}
      <button type="button" onClick={() => {
        workspace.refresh();
        setRestart((n) => n + 1);
        if (mode === 'draft' && snapshot && workspace.origin) dispatch({ type: 'retry', scope, snapshot });
      }} className="px-2 py-1 border border-line rounded-control-sm bg-transparent text-ink">Retry</button>
    </div>
    {mode === 'draft' && workspace.storageProblem && <p role="status" className="px-3 py-2 text-xs text-warning">{workspace.storageProblem}</p>}
    {mode === 'draft' && workspace.error && <p role="alert" className="px-3 py-2 text-sm text-danger">{workspace.error}{workspace.cached ? ' Showing the last draft saved on this device.' : ''}</p>}
    {mode === 'draft' && repairError && <p role="alert" className="px-3 py-2 text-sm text-danger">{repairError}</p>}
    {mode === 'draft' && failure && <div role="alert" className="shrink-0 max-h-[35%] overflow-auto px-3 py-2 border-b border-line bg-panel">
      <p className="font-semibold text-sm text-danger">The latest draft could not run{displayed ? '. Your previous preview is still available.' : ''}</p>
      <pre className="whitespace-pre-wrap break-words text-xs mt-1 text-ink">{errors.join('\n\n')}</pre>
      <button type="button" disabled={repairing || isStreaming || workspace.active || workspace.cached} onClick={async () => {
        if (!sessionId || !revision) return;
        const repair = repairScope.current;
        const controller = new AbortController();
        repairRequest.current = controller;
        setRepairing(true);
        setRepairError(null);
        try {
          const response = await fetch(`${AGENT_URL}/session/${sessionId}/workspace`, { method: 'POST', headers: authHeaders(), signal: controller.signal, body: JSON.stringify({ revision, errors }) });
          if (repairScope.current !== repair) return;
          if (!response.ok) { setRepairError(response.status === 409 ? 'The draft changed. Wait for its new preview, then try again.' : 'Could not send diagnostics. Retry when connected.'); workspace.refresh(); return; }
          onRepair();
        } catch {
          if (repairScope.current === repair && !controller.signal.aborted) setRepairError('Could not send diagnostics. Check your connection and retry.');
        } finally { if (repairScope.current === repair) { repairRequest.current = null; setRepairing(false); } }
      }} className="my-2 px-3 py-2 rounded-control-sm bg-accent text-white text-sm border-0 disabled:opacity-50">{repairing ? 'Preparing repair…' : 'Ask AI to fix'}</button>
    </div>}
    {mode === 'live' && liveUrl ? <iframe key={`live:${liveUrl}:${restart}`} src={liveUrl} title="Published app" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" className="w-full flex-1 min-h-0 border-0" />
      : <div className="relative flex-1 min-h-0">
        {!displayed && <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-muted"><p>{candidate ? 'Preparing your first runnable draft. New changes will follow automatically.' : workspace.error ? 'Retry loading the draft, or open the published app.' : 'Your draft will appear as the AI writes the app.'}</p></div>}
        {workspace.origin && frames.map((attempt) => <PreviewFrame key={attempt.id} attempt={attempt} origin={workspace.origin!} visible={displayed?.id === attempt.id}
          onStatus={(id, message) => setFrameStatus({ id, message })}
          onRunning={(id) => dispatch({ type: 'running', id })}
          onError={(id, error) => dispatch({ type: 'error', id, error })} />)}
      </div>}
  </div>;
}
