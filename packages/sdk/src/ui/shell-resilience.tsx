import {
  Component,
  createContext,
  type ErrorInfo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FreeAppStore } from '../index.js';

// Shell's resilience and feedback layer (#89): error boundary, toasts, offline
// banner, skip link, and scroll/focus on client-side route changes.

// ── Error boundary ──────────────────────────────────────────────

export interface ShellErrorContext {
  error: Error;
  /** Clear the error and render the screen again. */
  reset: () => void;
}

export interface ShellErrorBoundaryProps {
  app: FreeAppStore;
  /** Replace the fallback. The error is already recorded via `app.log`. */
  renderError?: ((ctx: ShellErrorContext) => ReactNode) | undefined;
  /** A change (the current route) clears a caught error, so navigating away recovers. */
  resetKey: string;
  children: ReactNode;
}

interface BoundaryState {
  error: Error | null;
  resetKey: string;
}

/**
 * Catches a render error in the app's content so one broken screen shows a
 * fallback instead of a white screen, and records it through `app.log`: an
 * error React catches never reaches `window.onerror`, so the logger's automatic
 * capture would miss it.
 */
export class ShellErrorBoundary extends Component<ShellErrorBoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(
    props: ShellErrorBoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.props.app.log._renderError(err.message, {
      stack: err.stack,
      componentStack: info.componentStack ?? undefined,
      path: typeof window === 'undefined' ? undefined : window.location.pathname,
    });
  }

  reset = (): void => this.setState({ error: null });

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.renderError) return this.props.renderError({ error, reset: this.reset });
    return (
      <div
        role="alert"
        className="fas-shell-error flex flex-1 flex-col items-center justify-center gap-3 px-4 py-12 text-center text-ink [&_h1]:m-0 [&_h1]:text-xl [&_p]:m-0 [&_p]:max-w-lg [&_p]:text-[0.9rem] [&_p]:text-muted"
      >
        <h1>Something went wrong</h1>
        <p>
          This screen hit an error and could not be shown. It has been reported. Try again, or use
          the navigation to go elsewhere.
        </p>
        <button
          type="button"
          className="fas-shell-error__retry min-h-11 cursor-pointer rounded-sm border-0 bg-accent px-5 font-semibold text-white focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
          onClick={this.reset}
        >
          Try again
        </button>
      </div>
    );
  }
}

// ── Toasts ──────────────────────────────────────────────────────

export type ToastVariant = 'info' | 'success' | 'error';

export interface ToastOptions {
  variant?: ToastVariant;
  /** Milliseconds before it dismisses itself; 0 keeps it until dismissed. Default 4000. */
  duration?: number;
}

export interface ToastApi {
  /** Show a message; returns its id. */
  show: (message: string, options?: ToastOptions) => number;
  dismiss: (id: number) => void;
}

interface QueuedToast {
  id: number;
  message: string;
  variant: ToastVariant;
  duration: number;
}

/** At most this many messages at once; the oldest goes first. */
const MAX_TOASTS = 4;

const ToastContext = createContext<ToastApi | null>(null);

/**
 * Raise a message from any screen inside `Shell` or `ToastProvider`. Messages
 * appear in that provider's single polite live region.
 *
 * ```tsx
 * const toast = useToast()
 * toast.show('Saved', { variant: 'success' })
 * ```
 */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast must be used inside <Shell> or <ToastProvider>');
  return api;
}

function ToastItem({ toast, onDismiss }: { toast: QueuedToast; onDismiss: (id: number) => void }) {
  useEffect(() => {
    if (toast.duration <= 0) return;
    const timer = setTimeout(() => onDismiss(toast.id), toast.duration);
    return () => clearTimeout(timer);
  }, [toast.id, toast.duration, onDismiss]);
  return (
    <div
      className="fas-toast pointer-events-auto flex items-center gap-3 rounded border-l-[3px] border-accent bg-popover py-1 pl-4 pr-1 text-sm text-ink shadow-lg data-[variant=success]:border-success data-[variant=error]:border-danger"
      data-variant={toast.variant}
    >
      <span>{toast.message}</span>
      <button
        type="button"
        className="fas-dismiss inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-[1.1rem] leading-none text-inherit opacity-75 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        aria-label="Dismiss"
        onClick={() => onDismiss(toast.id)}
      >
        ×
      </button>
    </div>
  );
}

/**
 * Toast queue for a custom frame. `Shell` already mounts one. The region is
 * always rendered, so it's already in the accessibility tree when a message
 * arrives (a live region created together with its first message is often not
 * announced). Items have no live role.
 */
export function ToastProvider({
  children,
  aboveBottomNav = false,
}: {
  children: ReactNode;
  /** Sit above the Shell's bottom tab bar (49px plus the bottom safe area). */
  aboveBottomNav?: boolean;
}) {
  const [toasts, setToasts] = useState<QueuedToast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback(
    (id: number) => setToasts((all) => all.filter((t) => t.id !== id)),
    [],
  );
  const show = useCallback((message: string, options: ToastOptions = {}) => {
    const id = nextId.current++;
    const toast: QueuedToast = {
      id,
      message,
      variant: options.variant ?? 'info',
      duration: options.duration ?? 4000,
    };
    setToasts((all) => [...all, toast].slice(-MAX_TOASTS));
    return id;
  }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className={`fas-toast-region pointer-events-none fixed ${aboveBottomNav ? 'bottom-[calc(69px+env(safe-area-inset-bottom,0px))]' : 'bottom-5'} left-1/2 z-[1100] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2`}
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ── Offline ─────────────────────────────────────────────────────

/** `navigator.onLine`, kept current by the browser's online/offline events. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    setOnline(navigator.onLine);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

/**
 * A banner under the topbar while the connection is down. Its polite live
 * region is always present, so the change is announced. Dismissible; clears
 * itself on reconnect, and a later drop shows it again.
 */
export function OfflineBanner() {
  const [{ online, dismissed }, setState] = useState(() => ({
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    dismissed: false,
  }));
  useEffect(() => {
    // Reset dismissal as part of the reconnect event, even when React batches
    // online/offline updates and never commits an intermediate online render.
    const up = () => setState({ online: true, dismissed: false });
    const down = () => setState((state) => ({ ...state, online: false }));
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    if (navigator.onLine) up();
    else down();
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return (
    <div role="status" aria-live="polite">
      {!online && !dismissed && (
        <div className="fas-offline flex items-center justify-between gap-3 border-b border-l-[3px] border-line border-l-warning bg-panel py-1 pl-4 pr-2 text-sm text-ink">
          <span>You're offline.</span>
          <button
            type="button"
            className="fas-dismiss inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-[1.1rem] leading-none text-inherit opacity-75 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
            aria-label="Dismiss offline notice"
            onClick={() => setState((state) => ({ ...state, dismissed: true }))}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

// ── Skip link ───────────────────────────────────────────────────

/**
 * The first focusable element: hidden until focused, moves focus to the shell's `<main id="main">`.
 * It appears just below the topbar so it never covers the topbar's nav or profile buttons (#885).
 */
export function SkipLink({ mainRef }: { mainRef: RefObject<HTMLElement | null> }) {
  return (
    // biome-ignore lint/a11y/useValidAnchor: a real link to #main (works without JS); the click handler only avoids a hash change.
    <a
      href="#main"
      className="fas-skip-link fixed left-2 top-16 z-[1200] -translate-y-[calc(100%+5rem)] whitespace-nowrap rounded-sm border-2 border-accent bg-popover px-4 py-[0.7rem] font-semibold text-ink no-underline focus:translate-y-0 focus:outline-2 focus:outline-accent focus:outline-offset-2"
      onClick={(e) => {
        // Focus directly rather than following the fragment: a hash change is a
        // history navigation, which a router would see as a route change.
        e.preventDefault();
        mainRef.current?.focus();
      }}
    >
      Skip to content
    </a>
  );
}

// ── Route changes: scroll and focus ─────────────────────────────

/**
 * Scroll and focus on client-side route changes. Forward navigation lands at the
 * top; back/forward returns to where that route was left. After either, focus
 * moves to the new screen's PageHeader `<h1>`, else to `<main>`.
 *
 * Only for client-side navigation (`enabled` = the app passed `onNavigate`):
 * with ordinary links every navigation is a page load, and the browser already
 * restores scroll and resets focus.
 *
 * Returns the function to call just before a forward navigation.
 */
export function useRouteChangeEffects(
  path: string,
  mainRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): () => void {
  const positions = useRef(new Map<string, number>());
  const lastPath = useRef(path);
  const kind = useRef<'push' | 'pop'>('push');

  useEffect(() => {
    if (!enabled) return;
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    // Runs before the re-render the same popstate causes, while the page still
    // shows the route being left.
    const onPop = () => {
      positions.current.set(lastPath.current, window.scrollY);
      kind.current = 'pop';
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.history.scrollRestoration = previous;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || path === lastPath.current) return;
    lastPath.current = path;
    const back = kind.current === 'pop';
    kind.current = 'push';
    // A frame later, so a router that renders the new screen in its own update
    // has committed it before we scroll to it and look for its heading.
    const frame = requestAnimationFrame(() => {
      const main = mainRef.current;
      // Forward links with fragments should reach their anchor, including when
      // returning from Profile. Back/forward keeps the saved scroll position.
      let anchor: HTMLElement | null = null;
      if (!back) {
        const hash = path.split('#').slice(1).join('#');
        if (hash) {
          try {
            anchor = document.getElementById(decodeURIComponent(hash));
          } catch {
            anchor = document.getElementById(hash);
          }
        }
      }
      if (anchor) anchor.scrollIntoView();
      else window.scrollTo(0, back ? (positions.current.get(path) ?? 0) : 0);
      const target = anchor ?? main?.querySelector<HTMLElement>('[data-fas-page-heading]') ?? main;
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [path, enabled, mainRef]);

  return useCallback(() => {
    positions.current.set(lastPath.current, window.scrollY);
    kind.current = 'push';
  }, []);
}
