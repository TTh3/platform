import { useCallback, useEffect, useState } from 'react';

function draftKey(accountId: string | null, sessionId: string | null): string | null {
  return accountId && sessionId ? `fas:builder-input:${encodeURIComponent(accountId)}:${encodeURIComponent(sessionId)}` : null;
}

export function readBuilderDraft(accountId: string | null, sessionId: string | null): string {
  const key = draftKey(accountId, sessionId);
  if (!key) return '';
  try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; }
}

export function saveBuilderDraft(accountId: string | null, sessionId: string | null, value: string): boolean {
  const key = draftKey(accountId, sessionId);
  if (!key) return value.length === 0;
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
    return true;
  } catch { return value.length === 0; }
}

/** Synchronous save means an explicit shell reload does not race a debounce. */
export function useBuilderDraftInput(accountId: string | null, sessionId: string | null): [string, (value: string) => void] {
  const key = draftKey(accountId, sessionId);
  const [state, setState] = useState(() => ({ key, value: readBuilderDraft(accountId, sessionId) }));
  useEffect(() => { setState({ key, value: readBuilderDraft(accountId, sessionId) }); }, [key, accountId, sessionId]);
  const setValue = useCallback((value: string) => {
    saveBuilderDraft(accountId, sessionId, value);
    setState({ key, value });
  }, [key, accountId, sessionId]);
  return [state.key === key ? state.value : readBuilderDraft(accountId, sessionId), setValue];
}
