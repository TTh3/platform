import type { Auth } from './auth.js';

/** Principal-aware session fixture; no real credentials or account identifiers. */
export function loggerAuth(initial: string | null = 'A') {
  const listeners = new Set<() => void>();
  const session = {
    user: initial ? { id: initial } : null,
    token: initial ? `token-${initial}` : null,
    onChange(listener: () => void) {
      listeners.add(listener);
      listener();
      return () => listeners.delete(listener);
    },
    change(principal: string | null, token = principal ? `token-${principal}` : null) {
      session.user = principal ? { id: principal } : null;
      session.token = token;
      for (const listener of listeners) listener();
    },
    handleUnauthorized(token?: string) {
      if (!token || token === session.token) session.change(null);
    },
    get listenerCount() {
      return listeners.size;
    },
  };
  return { session, auth: session as unknown as Auth };
}
