import { useEffect, useRef } from 'react';
import type { PreviewAttempt } from '../../lib/preview-schedule';

interface Props {
  attempt: PreviewAttempt;
  origin: string;
  visible: boolean;
  onStatus: (id: string, message: string) => void;
  onRunning: (id: string) => void;
  onError: (id: string, error: string) => void;
}

/** A stable runtime instance: source is sent once and compilation finishes once. */
export function PreviewFrame({ attempt, origin, visible, onStatus, onRunning, onError }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const handlers = useRef({ onStatus, onRunning, onError });
  handlers.current = { onStatus, onRunning, onError };
  useEffect(() => {
    let channel: MessageChannel | null = null;
    let closed = false;
    let initialized = false;
    let failed = false;
    const nonce = crypto.randomUUID();
    const timeout = setTimeout(() => {
      if (!closed) { failed = true; handlers.current.onError(attempt.id, 'The preview did not start. Check your connection, retry, or open the published app.'); }
    }, 60000);
    const onMessage = (event: MessageEvent) => {
      if (initialized || event.source !== frame.current?.contentWindow || event.origin !== origin || event.data?.type !== 'fas-preview-ready') return;
      initialized = true;
      channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => {
        if (closed || !data || typeof data !== 'object') return;
        if (data.type === 'connected' && data.nonce === nonce) {
          channel?.port1.postMessage({ type: 'snapshot', revision: attempt.snapshot.revision, files: attempt.snapshot.files });
          return;
        }
        if (data.revision !== attempt.snapshot.revision) return;
        if (data.type === 'status' && typeof data.message === 'string') handlers.current.onStatus(attempt.id, data.message.slice(0, 120));
        if (data.type === 'running' && !failed) { clearTimeout(timeout); handlers.current.onRunning(attempt.id); }
        if (data.type === 'error' && typeof data.error === 'string') {
          failed = true;
          clearTimeout(timeout);
          handlers.current.onError(attempt.id, data.error.slice(0, 2000));
        }
      };
      channel.port1.start();
      frame.current?.contentWindow?.postMessage({ type: 'fas-preview-connect', nonce }, origin, [channel.port2]);
    };
    window.addEventListener('message', onMessage);
    return () => { closed = true; clearTimeout(timeout); window.removeEventListener('message', onMessage); channel?.port1.close(); channel?.port2.close(); };
  }, [attempt.id, origin]);
  return <iframe ref={frame} src={origin} title={visible ? 'Draft preview' : 'Preparing draft preview'} aria-hidden={!visible} inert={!visible} tabIndex={visible ? 0 : -1} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" className={`absolute inset-0 w-full h-full border-0 ${visible ? '' : 'opacity-0 pointer-events-none'}`} />;
}
