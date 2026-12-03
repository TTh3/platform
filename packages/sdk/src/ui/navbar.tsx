import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  canFollowLink,
  isLocalRoute,
  routeHref,
  routePath,
  routeUrl,
  useCurrentLocation,
} from './navigation.js';

const MAX_INLINE_ITEMS = 4;

/** One screen in the app's main navigation. */
export interface NavItem {
  label: string;
  /** Same-origin path, e.g. `/` or `/notes`. */
  href: string;
  /** Optional icon, rendered before the label (mark it `aria-hidden`). */
  icon?: ReactNode;
  /**
   * Tab title while this item's route is current. Shell applies it; a screen's
   * own `useDocumentTitle` overrides it.
   */
  title?: string;
}

export interface NavBarProps {
  items: NavItem[];
  /**
   * The route to mark as current. Defaults to pathname, query and hash, kept in step
   * with back/forward (`popstate`). Pass your router's location when you use one.
   */
  currentPath?: string;
  /**
   * Client-side navigation: called instead of a full page load on a plain left
   * click. Without it the items are ordinary links.
   */
  onNavigate?: (href: string) => void;
  /**
   * `'bottom'` renders a fixed bottom tab bar (icon over label, 49px plus the
   * bottom safe area; icon-only 44px on a touch device in landscape) instead of
   * the topbar nav. Shell uses it below 640px for `navPlacement="bottom"`.
   */
  placement?: 'top' | 'bottom';
}

/** True below 640px wide (Tailwind's `sm`), following resizes and rotation. */
export function usePhoneWidth(): boolean {
  const query = '(max-width: 639.98px)';
  const [phone, setPhone] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const check = () => setPhone(mq.matches);
    check();
    mq.addEventListener('change', check);
    return () => mq.removeEventListener('change', check);
  }, []);
  return phone;
}

/** The browser's current URL path, query and hash, following back/forward. `initial` wins when given. */
export function useCurrentPath(initial?: string): [string, (path: string) => void] {
  return useCurrentLocation(initial);
}

/** The item to mark current: an exact match, else the longest prefix (`/notes` for `/notes/42`). */
export function activeHref(items: NavItem[], path: string): string | null {
  let best: string | null = null;
  let bestLength = -1;
  let bestSpecificity = -1;
  const currentUrl = routeUrl(path);
  const current = routePath(path);
  for (const { href } of items) {
    const url = routeUrl(href);
    if (!isLocalRoute(url)) continue;
    const candidate = routePath(url.pathname);
    const matches =
      (!url.search || url.search === currentUrl?.search) &&
      (!url.hash || url.hash === currentUrl?.hash) &&
      (candidate === current || (candidate !== '/' && current.startsWith(`${candidate}/`)));
    const specificity = url.search.length + url.hash.length;
    if (
      matches &&
      (candidate.length > bestLength ||
        (candidate.length === bestLength && specificity > bestSpecificity))
    ) {
      best = href;
      bestLength = candidate.length;
      bestSpecificity = specificity;
    }
  }
  return best;
}

/**
 * NavBar — the app's main navigation. Shell renders it in its topbar from the
 * `nav` prop; it also works on its own in a custom layout.
 *
 * `<nav aria-label="Main">` landmark, `aria-current="page"` on the current item,
 * 44px targets, visible focus. Up to four items that all have an icon stay in
 * the bar on phones as compact icon-over-word buttons. Otherwise, below 640px
 * the items fold into a menu button (`aria-expanded` / `aria-controls`; Escape
 * or a click outside closes it, Escape returns focus). Renders nothing when
 * there are no items.
 */
export function NavBar({ items, currentPath, onNavigate, placement = 'top' }: NavBarProps) {
  const [location, setLocation] = useCurrentLocation(currentPath);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const navRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Profile links, browser Back, and app-owned navigation can change routes
  // without going through this menu's own link handler.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a route change itself closes the drawer.
  useEffect(() => {
    setOpen(false);
  }, [location]);

  useEffect(() => {
    if (!open) return;
    const close = (returnFocus: boolean) => {
      setOpen(false);
      if (returnFocus) toggleRef.current?.focus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    const onPointer = (e: PointerEvent) => {
      if (!navRef.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  if (items.length === 0) return null;
  const current = activeHref(items, location);
  // A few icon + word items fit a phone's topbar, so they skip the menu (#885).
  const inline = items.length <= MAX_INLINE_ITEMS && items.every((item) => item.icon);

  const follow = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    setOpen(false);
    if (!onNavigate || !canFollowLink(e, href)) return;
    const destination = routeUrl(href)!;
    e.preventDefault();
    onNavigate(routeHref(destination));
    if (currentPath === undefined) setLocation(routeHref(destination));
  };

  if (placement === 'bottom') {
    return (
      <nav
        aria-label="Main"
        data-fas-bottom-nav=""
        className="fas-nav fas-nav--bottom fixed inset-x-0 bottom-0 z-[40] border-t border-line bg-panel py-[2px] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] landscape:pointer-coarse:py-0 landscape:pointer-coarse:pb-[env(safe-area-inset-bottom,0px)]"
      >
        <ul className="fas-nav__list m-0 flex list-none items-center gap-[4px] p-0 px-[4px]">
          {items.map((item) => (
            <li key={item.href} className="min-w-0 flex-1">
              <a
                href={item.href}
                aria-current={item.href === current ? 'page' : undefined}
                className="fas-nav__link flex h-[44px] min-w-[44px] flex-col items-center justify-center gap-[2px] rounded-sm px-[4px] text-[length:clamp(11px,0.6875rem,14px)] leading-[16px] font-semibold text-muted no-underline hover:bg-line hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
                onClick={(e) => follow(e, item.href)}
              >
                {item.icon}
                <span className="max-w-full truncate landscape:pointer-coarse:sr-only">
                  {item.label}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    );
  }

  return inline ? (
    <nav
      aria-label="Main"
      className="fas-nav fas-nav--inline mx-0 flex min-w-0 flex-auto items-center"
    >
      <ul className="fas-nav__list m-0 flex min-w-0 flex-auto list-none items-center gap-[4px] p-0">
        {items.map((item) => (
          <li key={item.href} className="min-w-0 flex-1 sm:flex-none">
            <a
              href={item.href}
              aria-current={item.href === current ? 'page' : undefined}
              className="fas-nav__link flex h-[44px] flex-col items-center justify-center gap-[2px] rounded-sm px-[8px] text-[length:clamp(11px,0.6875rem,14px)] leading-[16px] font-semibold text-muted no-underline hover:bg-line hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 sm:flex-row sm:gap-[6px] sm:whitespace-nowrap sm:px-[12px] sm:text-[14px] sm:leading-[20px]"
              onClick={(e) => follow(e, item.href)}
            >
              {item.icon}
              <span className="max-w-full truncate">{item.label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  ) : (
    <nav
      ref={navRef}
      aria-label="Main"
      className="fas-nav relative mx-0 flex min-w-0 flex-none items-center sm:flex-auto"
      data-open={open ? 'true' : 'false'}
    >
      <button
        ref={toggleRef}
        type="button"
        className="fas-nav__toggle inline-flex h-[44px] w-[44px] items-center justify-center rounded-sm border border-line bg-transparent p-0 text-ink cursor-pointer sm:hidden focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        aria-expanded={open}
        aria-controls={listId}
        aria-label="Menu"
        onClick={() => setOpen((o) => !o)}
      >
        <svg
          aria-hidden="true"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d={open ? 'M6 6l12 12M18 6L6 18' : 'M4 7h16M4 12h16M4 17h16'} />
        </svg>
      </button>
      <ul
        id={listId}
        className={`fas-nav__list fixed right-0 top-[49px] z-60 m-0 h-[calc(100dvh-49px)] w-[288px] max-w-[calc(100vw-16px)] flex-col items-stretch gap-[4px] overflow-y-auto border-l border-line bg-popover p-[12px] text-ink shadow-lg motion-safe:transition-transform motion-safe:duration-200 sm:static sm:h-auto sm:w-auto sm:max-w-none sm:translate-x-0 sm:flex-row sm:items-center sm:overflow-x-auto sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none ${open ? 'flex translate-x-0 motion-safe:animate-sdk-drawer sm:animate-none' : 'hidden translate-x-full sm:flex'}`}
      >
        {items.map((item) => (
          <li key={item.href} className="flex">
            <a
              href={item.href}
              aria-current={item.href === current ? 'page' : undefined}
              className="fas-nav__link inline-flex h-[44px] items-center gap-[6px] whitespace-nowrap rounded-sm px-[12px] text-[14px] font-semibold text-muted no-underline hover:bg-line hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
              onClick={(e) => follow(e, item.href)}
            >
              {item.icon}
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
