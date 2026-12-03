import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  Suspense,
  useLayoutEffect,
  useRef,
} from 'react';
import { useAuth } from '../hooks.js';
import type { FreeAppStore } from '../index.js';
import { Spinner, StatusBar, useStandalone } from './components.js';
import { TextSizeToggle, ThemeToggle } from './core.js';
import { activeHref, NavBar, type NavItem, usePhoneWidth } from './navbar.js';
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
import { type SettingDefinition, SettingsContext } from './settings.js';
import {
  OfflineBanner,
  ShellErrorBoundary,
  type ShellErrorContext,
  SkipLink,
  ToastProvider,
  useRouteChangeEffects,
} from './shell-resilience.js';

export type {
  AccountSectionProps,
  ProfileMenuProps,
  ProfilePageProps,
  SignInPromptProps,
} from './profile.js';
export { AccountSection, ProfileMenu, ProfilePage, SignInPrompt } from './profile.js';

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
   * Where the built-in `nav` shows on a phone. `'top'` (default): in the topbar.
   * `'bottom'`: below 640px wide the same `<nav aria-label="Main"
   * data-fas-bottom-nav>` is a fixed bottom tab bar (icon over label, 49px plus
   * the bottom safe area; icon-only 44px on a touch device in landscape) and the
   * status bar is not rendered. Use it for 3 to 5 primary screens, each with an
   * icon. From 640px up, and with `renderNav`, the nav stays in the topbar.
   */
  navPlacement?: 'top' | 'bottom';
  /**
   * Header control slot. Rendered in the topbar beside the settings icon,
   * inside `[data-fas-header-actions]`. Put app buttons here instead of
   * patching the header DOM. The settings icon opens Settings, then becomes its
   * close control while the built-in Settings screen is open.
   */
  headerActions?: ReactNode;
  /**
   * Client-side navigation for nav clicks (e.g. your router's `navigate`).
   * Without it, nav items are ordinary links (full page load).
   */
  onNavigate?: (href: string) => void;
  /** App-owned settings route. Omit to use the built-in /settings page (`/profile` redirects there). */
  profileHref?: string;
  /**
   * The app's preferences, declared once. Shell renders them at the top of
   * Settings and saves each value on the device (and across tabs) with no app
   * code; read one with `useSetting(key)`.
   *
   * ```tsx
   * <Shell settings={[{ key: 'autoplay', label: 'Autoplay', type: 'toggle', default: true }]} />
   * ```
   */
  settings?: SettingDefinition[];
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
   * Whether the app uses accounts. Default `false`: the topbar's settings icon
   * opens Settings with no Account section. `true` adds Settings → Account (sign
   * in with GitHub or Google, sign out, delete account) and lets `requireAuth`
   * work. The topbar never shows sign-in or an avatar either way.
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
   * What the app is. Shown at the bottom of the built-in Settings page, above a
   * link to the app's FreeAppStore listing. Don't give About its own screen or
   * nav item.
   */
  about?: ReactNode;
  /**
   * The 16px strip at the bottom of an installed app, and the only place the
   * app's name shows: the name plus the app's address, a link to the app's
   * FreeAppStore page. It keeps buttons out of
   * the curved bottom edge and home indicator. Not shown in a browser tab.
   * Default `true`.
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
  navPlacement = 'top',
  headerActions,
  onNavigate,
  profileHref,
  settings,
  renderError,
  renderLoading,
  requireAuth = false,
  signIn = false,
  showThemeToggle = true,
  headerAppearance = true,
  statusBar = true,
  about,
}: ShellProps) {
  const { user, loading } = useAuth(app);
  const phone = usePhoneWidth();
  // The bottom tab bar owns the bottom safe area, so the status bar is not rendered with it.
  const bottomNav = navPlacement === 'bottom' && !renderNav && !!nav?.length && phone;
  const showStatusBar = useStandalone() && statusBar && !bottomNav;
  const [currentLocation, setCurrentLocation] = useCurrentLocation();
  const currentPath = routeUrl(currentLocation)?.pathname ?? '/';
  const mainRef = useRef<HTMLElement>(null);
  const initialTitle = useRef(typeof document === 'undefined' ? '' : document.title);
  const beforeNavigate = useRouteChangeEffects(currentLocation, mainRef, !!onNavigate);
  const profileTarget = routeUrl(profileHref ?? '/settings');
  // `/profile` was the built-in route before #896: redirect it to Settings.
  const legacyProfile = !profileHref && routePath(currentPath) === '/profile';
  const isProfile =
    legacyProfile ||
    (isLocalRoute(profileTarget) &&
      routePath(currentPath) === routePath(profileTarget.pathname) &&
      (!profileHref ||
        ((!profileTarget.search || routeUrl(currentLocation)?.search === profileTarget.search) &&
          (!profileTarget.hash || routeUrl(currentLocation)?.hash === profileTarget.hash))));
  const builtInProfile = !profileHref && isProfile;
  const profileLink =
    (profileHref && profileTarget ? routeHref(profileTarget) : profileHref) ??
    (isProfile
      ? currentLocation
      : typeof window === 'undefined'
        ? '/settings'
        : `/settings?returnTo=${encodeURIComponent(currentLocation)}`);
  const returnHref = profileReturnHref(currentLocation);
  const displayAppName = normalizeShellAppName(appName);
  const accountLabel = 'Settings';
  // A nav item's `title` becomes the tab title on its route. A layout effect
  // runs before every passive effect, so a screen's own useDocumentTitle wins.
  const navItems = nav ?? [];
  const navTitle = builtInProfile
    ? `${accountLabel}${displayAppName ? ` — ${displayAppName}` : ''}`
    : (navItems.find((item) => item.href === activeHref(navItems, currentLocation))?.title ??
      (!profileHref ? displayAppName || initialTitle.current : undefined));
  useLayoutEffect(() => {
    if (!legacyProfile) return;
    const url = routeUrl(currentLocation);
    if (!url) return;
    url.pathname = '/settings';
    const href = routeHref(url);
    window.history.replaceState(window.history.state, '', href);
    setCurrentLocation(href);
  }, [legacyProfile, currentLocation, setCurrentLocation]);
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
        {...(bottomNav ? { placement: 'bottom' as const } : {})}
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
    <SettingsContext.Provider value={{ appId: app.appId, settings: settings ?? [] }}>
      <ToastProvider aboveBottomNav={bottomNav}>
        {/* The status bar pads for the bottom safe area itself; where it is hidden (touch landscape, #913) the frame does. The bottom tab bar pads it too, and the frame reserves the bar's height (#924). */}
        <div
          className={`min-h-[100dvh] flex flex-col ${bottomNav ? 'pb-[calc(49px+env(safe-area-inset-bottom,0px))] landscape:pointer-coarse:pb-[calc(45px+env(safe-area-inset-bottom,0px))]' : showStatusBar ? 'landscape:pointer-coarse:pb-[env(safe-area-inset-bottom,0px)]' : 'pb-[env(safe-area-inset-bottom,0px)]'}`}
        >
          <SkipLink mainRef={mainRef} />
          {/* Fixed px chrome: 44px targets + 2px padding + border = 49px at every text size (#908). */}
          <header className="flex flex-wrap items-center justify-between gap-[8px] pl-[max(8px,env(safe-area-inset-left,0px))] pr-[max(8px,env(safe-area-inset-right,0px))] py-[2px] border-b border-line bg-panel sticky top-0 z-[50]">
            {bottomNav ? null : navNode}
            <div className="ml-auto flex max-w-full min-w-0 flex-wrap items-center gap-[8px] [&>button]:min-h-[44px] [&>button]:min-w-[44px]">
              {/* Built-in Profile owns appearance settings. Custom profile routes retain header access. */}
              {profileHref && headerAppearance && <TextSizeToggle />}
              {profileHref && headerAppearance && showThemeToggle && <ThemeToggle />}
              {headerActions ? (
                <div
                  data-fas-header-actions=""
                  className="flex max-w-full min-w-0 flex-wrap items-center gap-[8px] [overflow-wrap:anywhere]"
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
                  <span className="sr-only">{accountLabel}</span>
                </a>
              )}
            </div>
          </header>
          <OfflineBanner />
          <main
            id="main"
            ref={mainRef}
            tabIndex={-1}
            className="fas-main flex-1 flex flex-col pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]"
          >
            <ShellErrorBoundary app={app} renderError={renderError} resetKey={currentLocation}>
              <Suspense fallback={loadingNode}>
                {builtInProfile ? (
                  <ProfilePage
                    app={app}
                    showThemeToggle={showThemeToggle}
                    appName={displayAppName}
                    about={about}
                    signIn={signIn}
                    {...(settings ? { settings } : {})}
                  />
                ) : requireAuth && signIn && !user && !isProfile ? (
                  <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                    <h1 className="text-2xl font-bold text-ink mb-2">
                      {displayAppName || 'Welcome'}
                    </h1>
                    <p className="text-muted mb-4">Sign in to continue.</p>
                    <a href={profileLink} className="text-accent underline" onClick={openProfile}>
                      Open Settings to sign in
                    </a>
                  </div>
                ) : (
                  children
                )}
              </Suspense>
            </ShellErrorBoundary>
          </main>
          {bottomNav ? navNode : null}
          {showStatusBar && <StatusBar appName={displayAppName} appId={app.appId} />}
        </div>
      </ToastProvider>
    </SettingsContext.Provider>
  );
}
