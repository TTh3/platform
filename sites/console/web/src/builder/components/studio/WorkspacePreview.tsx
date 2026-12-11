import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AGENT_URL, authHeaders } from '../../lib/api';

interface Props {
  accountId: string;
  sessionId: string | null;
  isStreaming: boolean;
  updateSignal: number;
  liveUrl: string | null;
  onRepair: () => void;
}

export function WorkspacePreview({ accountId, sessionId, isStreaming, updateSignal, liveUrl, onRepair }: Props) {
  const workspace = useWorkspace(accountId, sessionId, isStreaming, updateSignal);
  const [mode, setMode] = useState<'draft' | 'live'>('draft');
  const [restart, setRestart] = useState(0);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [status, setStatus] = useState('Loading workspace…');
  const [diagnostics, setDiagnostics] = useState<{ revision: string; errors: string[] } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const snapshot = workspace.snapshot;
  const revision = snapshot?.revision;
  const errors = diagnostics && diagnostics.revision === revision ? diagnostics.errors : [];
  const repairScope = useRef('');
  const repairRequest = useRef<AbortController | null>(null);
  repairScope.current = `${accountId}:${sessionId}:${revision}`;

  useEffect(() => {
    setRepairing(false);
    setRepairError(null);
    return () => { repairRequest.current?.abort(); repairRequest.current = null; };
  }, [accountId, sessionId, revision]);

  useEffect(() => { setMode('draft'); setDiagnostics(null); }, [accountId, sessionId]);

  useEffect(() => {
    if (!snapshot || !workspace.origin || mode !== 'draft') return;
    const origin = workspace.origin;
    let channel: MessageChannel | null = null;
    let closed = false;
    let initialized = false;
    const nonce = crypto.randomUUID();
    setStatus('Starting preview…');
    setDiagnostics(null);
    setRepairError(null);
    const timeout = setTimeout(() => {
      if (!closed) setDiagnostics({ revision: snapshot.revision, errors: ['The preview did not start. Check your connection, retry, or open the published app.'] });
    }, 60000);
    const onMessage = (event: MessageEvent) => {
      if (initialized || event.source !== frame.current?.contentWindow || event.origin !== origin || event.data?.type !== 'fas-preview-ready') return;
      initialized = true;
      channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => {
        if (closed || !data || typeof data !== 'object') return;
        if (data.type === 'connected' && data.nonce === nonce) {
          channel?.port1.postMessage({ type: 'snapshot', revision: snapshot.revision, files: snapshot.files });
          return;
        }
        if (data.revision !== snapshot.revision) return;
        if (data.type === 'status' && typeof data.message === 'string') setStatus(data.message.slice(0, 120));
        if (data.type === 'running') { clearTimeout(timeout); setStatus('Draft preview'); setDiagnostics({ revision: snapshot.revision, errors: [] }); }
        if (data.type === 'error' && typeof data.error === 'string') {
          clearTimeout(timeout);
          setDiagnostics((previous) => ({ revision: snapshot.revision, errors: [...new Set([...(previous?.revision === snapshot.revision ? previous.errors : []), data.error.slice(0, 2000)])].slice(-5) }));
        }
      };
      channel.port1.start();
      frame.current?.contentWindow?.postMessage({ type: 'fas-preview-connect', nonce }, origin, [channel.port2]);
    };
    window.addEventListener('message', onMessage);
    return () => { closed = true; clearTimeout(timeout); window.removeEventListener('message', onMessage); channel?.port1.close(); channel?.port2.close(); };
  }, [workspace.origin, revision, restart, mode]);

  useEffect(() => {
    if (!sessionId || !revision || !diagnostics || diagnostics.revision !== revision || workspace.cached) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`${AGENT_URL}/session/${sessionId}/workspace`, {
        method: 'POST', headers: authHeaders(), signal: controller.signal,
        body: JSON.stringify({ revision, errors }),
      }).catch(() => {}); // The visible diagnostics remain available to copy/retry.
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [sessionId, revision, diagnostics, workspace.cached]);

  const hasFiles = snapshot && Object.keys(snapshot.files).length > 0;
  return <div className="flex flex-1 min-h-0 flex-col bg-(--paper-deep)">
    <div className="flex shrink-0 items-center gap-2 px-3 py-2 border-b border-line text-xs bg-panel">
      <button type="button" onClick={() => setMode('draft')} aria-pressed={mode === 'draft'} className={`px-2 py-1 rounded-control-sm border border-line ${mode === 'draft' ? 'bg-accent text-white' : 'bg-transparent text-ink'}`}>Draft</button>
      {liveUrl && <button type="button" onClick={() => setMode('live')} aria-pressed={mode === 'live'} className={`px-2 py-1 rounded-control-sm border border-line ${mode === 'live' ? 'bg-accent text-white' : 'bg-transparent text-ink'}`}>Published</button>}
      <span role="status" className="min-w-0 flex-1 truncate text-muted">{mode === 'live' ? 'Published app' : errors.length ? 'Preview needs attention' : workspace.cached ? 'Recovered draft' : status}</span>
      <button type="button" onClick={() => { workspace.refresh(); setRestart((n) => n + 1); }} className="px-2 py-1 border border-line rounded-control-sm bg-transparent text-ink">Retry</button>
    </div>
    {mode === 'draft' && <p className="px-3 py-1 text-xs text-muted border-b border-line">Changes appear here before publishing, with separate preview data. Check sign-in and install features in the published app.</p>}
    {mode === 'draft' && workspace.storageProblem && <p role="status" className="px-3 py-2 text-xs text-warning">{workspace.storageProblem}</p>}
    {mode === 'draft' && workspace.error && <p role="alert" className="px-3 py-2 text-sm text-danger">{workspace.error}{workspace.cached ? ' Showing the last draft saved on this device.' : ''}</p>}
    {mode === 'draft' && repairError && <p role="alert" className="px-3 py-2 text-sm text-danger">{repairError}</p>}
    {mode === 'draft' && errors.length > 0 && <div role="alert" className="shrink-0 max-h-[35%] overflow-auto px-3 py-2 border-b border-line bg-panel">
      <p className="font-semibold text-sm text-danger">The draft could not run</p>
      <pre className="whitespace-pre-wrap break-words text-xs mt-1 text-ink">{errors.join('\n\n')}</pre>
      <button type="button" disabled={repairing || isStreaming || workspace.cached} onClick={async () => {
        if (!sessionId || !revision) return;
        const scope = repairScope.current;
        const controller = new AbortController();
        repairRequest.current = controller;
        setRepairing(true);
        setRepairError(null);
        try {
          const response = await fetch(`${AGENT_URL}/session/${sessionId}/workspace`, { method: 'POST', headers: authHeaders(), signal: controller.signal, body: JSON.stringify({ revision, errors }) });
          if (repairScope.current !== scope) return;
          if (!response.ok) { setRepairError(response.status === 409 ? 'The draft changed. Wait for its new preview, then try again.' : 'Could not send diagnostics. Retry when connected.'); workspace.refresh(); return; }
          onRepair();
        } catch {
          if (repairScope.current === scope && !controller.signal.aborted) setRepairError('Could not send diagnostics. Check your connection and retry.');
        } finally { if (repairScope.current === scope) { repairRequest.current = null; setRepairing(false); } }
      }} className="my-2 px-3 py-2 rounded-control-sm bg-accent text-white text-sm border-0 disabled:opacity-50">{repairing ? 'Preparing repair…' : 'Ask AI to fix'}</button>
    </div>}
    {mode === 'live' && liveUrl ? <iframe key={`live:${liveUrl}:${restart}`} src={liveUrl} title="Published app" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" className="w-full flex-1 min-h-0 border-0" />
      : hasFiles && workspace.origin ? <iframe ref={frame} key={`${workspace.origin}:${revision}:${restart}`} src={workspace.origin} title="Draft preview" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" className="w-full flex-1 min-h-0 border-0" />
      : <div className="flex flex-1 items-center justify-center p-8 text-center text-muted"><p>{workspace.error ? 'Retry loading the draft, or open the published app.' : 'Your draft will appear as the AI writes the app.'}</p></div>}
  </div>;
}
