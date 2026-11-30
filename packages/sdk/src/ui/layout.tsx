import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  Suspense,
  useLayoutEffect,
  useRef,
} from 'react';
import { useAuth } from '../hooks.js';
import type { FreeAppStore } from '../index.js';
import { Spinner, StatusBar } from './components.js';
import { Avatar, TextSizeToggle, ThemeToggle } from './core.js';
import { activeHref, NavBar, type NavItem } from './navbar.js';
import {
  canFollowLink,
  isLocalRoute,
  profileReturnHref,
  routeHref,
  routePath,
  routeUrl,
  useCurrentLocation,
} from './navigation.js';
import { ProfilePage } from './profile.js';
import {
  OfflineBanner,
  ShellErrorBoundary,
  type ShellErrorContext,
  SkipLink,
  ToastProvider,
  useRouteChangeEffects,
} from './shell-resilience.js';

export type { AccountSectionProps, ProfileMenuProps, ProfilePageProps } from './profile.js';
export { AccountSection, ProfileMenu, ProfilePage } from './profile.js';

// ---------------------------------------------------------------------------
// Shell (also exported as FasShell for backwards compatibility)
// ---------------------------------------------------------------------------

export interface ShellNavContext {
  items: NavItem[];
  /** The path the shell considers current (pathname, query and hash, following back/forward). */
  currentPath: string;
  /** Navigate to `href`: the shell's `onNavigate`, else a full page load. */
  onNavigate: (href: string) => void;
}

export interface ShellProps {
  app: FreeAppStore;
  children: ReactNode;
  appName?: string;
  /**
   * The app's screens — the standard way to give an app navigation. Shell
   * renders them as a `<nav aria-label="Main">` in its topbar, marks the current
   * route, and collapses to a menu button on small screens.
   *
   * ```tsx
   * <Shell app={fas} appName="Notes" nav={[{ label: 'Notes', href: '/' }, { label: 'Tags', href: '/tags' }]}>
   * ```
   */
  nav?: NavItem[];
  /** Replace the built-in NavBar (still placed in the topbar) with your own. */
  renderNav?: (ctx: ShellNavContext) => ReactNode;
  /**
   * Header control slot. Rendered in the topbar beside the profile avatar,
   * inside `[data-fas-header-actions]`. Put app buttons here instead of
   * patching the header DOM. The avatar links to Profile, then becomes its
   * close control while the built-in Profile screen is open.
   */
  headerActions?: ReactNode;
  /**
   * Client-side navigation for nav clicks (e.g. your router's `navigate`).
   * Without it, nav items are ordinary links (full page load).
   */
  onNavigate?: (href: string) => void;
  /** App-owned profile route for both auth states. Omit to use the built-in /profile page. */
  profileHref?: string;
  /**
   * Replace the fallback shown when a screen throws while rendering. The error
   * is already recorded via `app.log`; call `reset` to retry.
   */
  renderError?: (ctx: ShellErrorContext) => ReactNode;
  /** Replace the spinner shown while a lazy-loaded screen loads. */
  renderLoading?: () => ReactNode;
  /** Ignored with `signIn={false}`: an app without accounts cannot require one. */
  requireAuth?: boolean;
  /**
   * Whether the app offers sign-in. Default `true`. Apps that keep everything on
   * the device and only need preferences pass `false`: the Profile route becomes
   * Settings (appearance, install, About, your `ProfilePage` children) with no
   * sign-in or account sections, and the topbar shows a settings icon instead
   * of the avatar.
   */
  signIn?: boolean;
  showThemeToggle?: boolean;
  /**
   * With an app-owned `profileHref`, show the text-size and theme buttons in
   * the topbar. Set `false` when that profile page offers them itself, for
   * example by rendering `ProfilePage`. Default `true`.
   */
  headerAppearance?: boolean;
  /**
   * What the app is. Shown at the bottom of the built-in Profile page, above a
   * link to the app's FreeAppStore listing. Don't give About its own screen or
   * nav item.
   */
  about?: ReactNode;
  /**
   * The 16px strip at the bottom of the app, and the only place the app's name
   * shows: the name plus "Save to home screen" in a browser tab, the name plus
   * the app's address once installed. Default `true`.
   */
  statusBar?: boolean;
}

function normalizeShellAppName(appName?: string) {
  return appName === 'AppStore' ? 'FreeAppStore' : appName;
}

/**
 * Full wrapper: skip link, sticky topbar with main navigation, offline banner,
 * main content (error boundary + Suspense), toast region, bottom status bar, safe-area padding. Optional auth
 * gate. On client-side navigation (`onNavigate`) it scrolls to the top (or back
 * to where the route was left) and moves focus to the new screen's heading.
 */
export function Shell({
  app,
  children,
  appName,
  nav,
  renderNav,
  headerActions,
  onNavigate,
  profileHref,
  renderError,
  renderLoading,
  requireAuth = false,
  signIn = true,
  showThemeToggle = true,
  headerAppearance = true,
  statusBar = true,
  about,
}: ShellProps) {
  const { user, loading } = useAuth(app);
  const [currentLocation, setCurrentLocation] = useCurrentLocation();
  const currentPath = routeUrl(currentLocation)?.pathname ?? '/';
  const mainRef = useRef<HTMLElement>(null);
  const initialTitle = useRef(typeof document === 'undefined' ? '' : document.title);
  const beforeNavigate = useRouteChangeEffects(currentLocation, mainRef, !!onNavigate);
  const profileTarget = routeUrl(profileHref ?? '/profile');
  const isProfile =
    isLocalRoute(profileTarget) &&
    routePath(currentPath) === routePath(profileTarget.pathname) &&
    (!profileHref ||
      ((!profileTarget.search || routeUrl(currentLocation)?.search === profileTarget.search) &&
        (!profileTarget.hash || routeUrl(currentLocation)?.hash === profileTarget.hash)));
  const builtInProfile = !profileHref && isProfile;
  const profileLink =
    (profileHref && profileTarget ? routeHref(profileTarget) : profileHref) ??
    (isProfile
      ? currentLocation
      : typeof window === 'undefined'
        ? '/profile'
        : `/profile?returnTo=${encodeURIComponent(currentLocation)}`);
  const returnHref = profileReturnHref(currentLocation);
  const displayAppName = normalizeShellAppName(appName);
  // Without sign-in the profile route is a Settings page (#885).
  const accountLabel = signIn ? 'Profile' : 'Settings';
  // A nav item's `title` becomes the tab title on its route. A layout effect
  // runs before every passive effect, so a screen's own useDocumentTitle wins.
  const navItems = nav ?? [];
  const navTitle = builtInProfile
    ? `${accountLabel}${displayAppName ? ` — ${displayAppName}` : ''}`
    : (navItems.find((item) => item.href === activeHref(navItems, currentLocation))?.title ??
      (!profileHref ? displayAppName || initialTitle.current : undefined));
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-apply on every route change, even when two routes share a title.
  useLayoutEffect(() => {
    if (navTitle !== undefined) document.title = navTitle;
  }, [navTitle, currentLocation]);

  if (loading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center">
        <p className="text-muted">Loading...</p>
      </div>
    );
  }

  // Client-side navigation goes through the shell so it knows the route changed.
  // Without onNavigate, items are plain links.
  const navigate = onNavigate
    ? (href: string) => {
        const destination = routeUrl(href);
        if (!isLocalRoute(destination)) {
          window.location.assign(href);
          return;
        }
        beforeNavigate();
        onNavigate(routeHref(destination));
        setCurrentLocation(routeHref(destination));
      }
    : undefined;
  const followShellLink = (event: ReactMouseEvent<HTMLAnchorElement>, href: string) => {
    if (!navigate || !canFollowLink(event, href)) return;
    event.preventDefault();
    if (routeUrl(href)?.href === routeUrl(currentLocation)?.href) return;
    navigate(href);
  };
  const openProfile = (event: ReactMouseEvent<HTMLAnchorElement>) =>
    followShellLink(event, profileLink);
  const closeProfile = (event: ReactMouseEvent<HTMLAnchorElement>) =>
    followShellLink(event, returnHref);
  const navNode =
    navItems.length === 0 ? null : renderNav ? (
      renderNav({
        items: navItems,
        currentPath: currentLocation,
        onNavigate: navigate ?? ((href) => window.location.assign(href)),
      })
    ) : (
      <NavBar
        items={navItems}
        currentPath={currentLocation}
        {...(navigate ? { onNavigate: navigate } : {})}
      />
    );

  const loadingNode = renderLoading ? (
    renderLoading()
  ) : (
    <div className="fas-shell-loading flex flex-1 items-center justify-center px-4 py-12">
      <Spinner size={28} />
    </div>
  );

  return (
    <ToastProvider>
      {/* The status bar pads for the bottom safe area itself. */}
      <div
        className={`min-h-[100dvh] flex flex-col${statusBar ? '' : ' pb-[env(safe-area-inset-bottom,0px)]'}`}
      >
        <SkipLink mainRef={mainRef} />
        <header className="flex flex-wrap items-center justify-between gap-2 p-[0.5rem_1rem] border-b border-line bg-panel sticky top-0 z-[50]">
          {navNode}
          <div className="ml-auto flex max-w-full min-w-0 flex-wrap items-center gap-2 [&>button]:min-h-[44px] [&>button]:min-w-[44px]">
            {/* Built-in Profile owns appearance settings. Custom profile routes retain header access. */}
            {profileHref && headerAppearance && <TextSizeToggle />}
            {profileHref && headerAppearance && showThemeToggle && <ThemeToggle />}
            {headerActions ? (
              <div
                data-fas-header-actions=""
                className="flex max-w-full min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]"
              >
                {headerActions}
              </div>
            ) : null}
            {builtInProfile ? (
              <a
                href={returnHref}
                aria-label={`Close ${accountLabel.toLowerCase()}`}
                className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                onClick={closeProfile}
              >
                <svg
                  aria-hidden="true"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
                <span className="sr-only">Close {accountLabel.toLowerCase()}</span>
              </a>
            ) : (
              <a
                href={profileLink}
                aria-label={accountLabel}
                aria-current={isProfile ? 'page' : undefined}
                className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                onClick={openProfile}
              >
                {signIn ? (
                  <Avatar user={user} size={user ? 32 : 24} />
                ) : (
                  <svg
                    aria-hidden="true"
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                )}
              </a>
            )}
          </div>
        </header>
        <OfflineBanner />
        <main id="main" ref={mainRef} tabIndex={-1} className="fas-main flex-1 flex flex-col">
          <ShellErrorBoundary app={app} renderError={renderError} resetKey={currentLocation}>
            <Suspense fallback={loadingNode}>
              {builtInProfile ? (
                <ProfilePage
                  app={app}
                  showThemeToggle={showThemeToggle}
                  appName={displayAppName}
                  about={about}
                  signIn={signIn}
                />
              ) : requireAuth && signIn && !user && !isProfile ? (
                <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                  <h1 className="text-2xl font-bold text-ink mb-2">
                    {displayAppName || 'Welcome'}
                  </h1>
                  <p className="text-muted mb-4">Sign in to continue.</p>
                  <a href={profileLink} className="text-accent underline" onClick={openProfile}>
                    Open profile to sign in
                  </a>
                </div>
              ) : (
                children
              )}
            </Suspense>
          </ShellErrorBoundary>
        </main>
        {statusBar && <StatusBar appName={displayAppName} />}
      </div>
    </ToastProvider>
  );
}
