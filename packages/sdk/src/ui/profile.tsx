import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useAuth, useTheme } from '../hooks.js';
import type { FreeAppStore } from '../index.js';
import { getPwaInstallState, requestPwaInstall, subscribePwaInstall } from '../pwa.js';
import { installGuide, Modal, useStandalone } from './components.js';
import { Avatar, SignInButton, TEXT_SIZES, ThemeToggle, useTextSize } from './core.js';
import { FriendRequestBadge, FriendsList } from './friends.js';
import {
  canFollowLink,
  isLocalRoute,
  routeHref,
  routePath,
  routeUrl,
  useCurrentLocation,
} from './navigation.js';
import { PageHeader } from './page.js';
import { type SettingDefinition, settingOptions, useSettingValue } from './settings.js';

/** Shared by both public profile surfaces so failures and duplicate clicks behave alike. */
function useAccountDeletion(deleteAccount: () => Promise<void>, onDeleted?: () => void) {
  const deleting = useRef(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const remove = async () => {
    if (deleting.current) return;
    if (
      !confirm(
        'Delete your account? This permanently removes ALL your data across ALL apps. This cannot be undone.',
      )
    )
      return;
    if (!confirm('Are you absolutely sure? Last chance.')) return;
    deleting.current = true;
    setDeletePending(true);
    setDeleteError('');
    try {
      await deleteAccount();
      onDeleted?.();
    } catch {
      setDeleteError('Unable to delete your account. Please try again.');
    } finally {
      deleting.current = false;
      setDeletePending(false);
    }
  };
  return { pending: deletePending, error: deleteError, remove };
}

// ---------------------------------------------------------------------------
// AccountSection
// ---------------------------------------------------------------------------

export interface AccountSectionProps {
  app: FreeAppStore;
  /** In-app settings route. Default `/settings`, which keeps a safe `returnTo`. */
  profileHref?: string;
  /**
   * Client-side navigation for the avatar. Without it the avatar is an ordinary
   * link. The avatar never starts sign-in.
   */
  onNavigate?: (href: string) => void;
  /** Current in-app URL when the app owns the router. Omit to follow the browser. */
  location?: string;
  /** App-specific settings, rendered after the identity block. */
  children?: ReactNode;
}

/**
 * Embeddable account block for a custom sidebar, settings page, or header.
 * Signed out, it offers GitHub and Google and an avatar link to the profile.
 * Signed in, the avatar and name link to the profile. The avatar never signs in.
 */
export function AccountSection({
  app,
  profileHref = '/settings',
  onNavigate,
  location,
  children,
}: AccountSectionProps) {
  const { user, loading } = useAuth(app);
  const [currentLocation] = useCurrentLocation(location);
  const target = routeUrl(profileHref);
  const onProfile =
    isLocalRoute(target) &&
    routePath(currentLocation) === routePath(target.pathname) &&
    (!target.search || routeUrl(currentLocation)?.search === target.search) &&
    (!target.hash || routeUrl(currentLocation)?.hash === target.hash);
  const profileLink =
    profileHref === '/settings'
      ? onProfile
        ? currentLocation
        : `/settings?returnTo=${encodeURIComponent(currentLocation)}`
      : target && isLocalRoute(target)
        ? routeHref(target)
        : profileHref;
  const openProfile = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate || !canFollowLink(event, profileLink)) return;
    event.preventDefault();
    const destination = routeUrl(profileLink);
    if (!destination || destination.href === routeUrl(currentLocation)?.href) return;
    onNavigate(routeHref(destination));
  };

  return (
    <section aria-label="Account" className="flex flex-col gap-3">
      <a
        href={profileLink}
        aria-label="Settings"
        className="inline-flex min-h-11 min-w-11 items-center gap-3 self-start rounded-full text-ink no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        onClick={openProfile}
      >
        <Avatar user={user} size={user ? 32 : 24} />
        {user ? (
          <span className="[overflow-wrap:anywhere] font-semibold text-ink">{user.login}</span>
        ) : null}
      </a>
      {!loading && !user ? (
        <div className="flex flex-col gap-3">
          <SignInButton app={app} provider="github" />
          <SignInButton app={app} provider="google" />
        </div>
      ) : null}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// ProfileMenu
// ---------------------------------------------------------------------------

export interface ProfileMenuProps {
  app: FreeAppStore;
  showThemeToggle?: boolean;
  children?: ReactNode;
}

/** Avatar button that opens dropdown: username, theme toggle, sign out, delete account. */
export function ProfileMenu({ app, showThemeToggle = true, children }: ProfileMenuProps) {
  const { user, signOut, deleteAccount } = useAuth(app);
  const [open, setOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const {
    pending: deletePending,
    error: deleteError,
    remove: handleDelete,
  } = useAccountDeletion(deleteAccount, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const handler = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handler);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', handler);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!user) return null;

  const handleSignOut = () => {
    signOut();
    setOpen(false);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        ref={toggleRef}
        aria-label="Profile menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="bg-transparent border-2 border-line rounded-full p-0 cursor-pointer w-11 h-11 overflow-hidden flex items-center justify-center"
      >
        <Avatar user={user} size={28} />
      </button>
      {open && (
        <div className="absolute top-10 right-0 bg-popover border border-line rounded shadow-sm w-64 max-w-[calc(100vw-2rem)] p-[0.5rem_0] z-[100]">
          <div className="p-[0.5rem_1rem] border-b border-line text-[0.85rem] font-bold text-ink [overflow-wrap:anywhere]">
            {user.login}
          </div>
          {showThemeToggle && (
            <div className="p-[0.5rem_1rem] border-b border-line flex items-center justify-between">
              <span className="text-[0.85rem] text-muted">Theme</span>
              <ThemeToggle />
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              app.keys.manage();
              setOpen(false);
            }}
            className="block w-full p-[0.5rem_1rem] bg-transparent border-0 text-left text-[0.85rem] cursor-pointer text-ink font-[inherit]"
          >
            API Keys
          </button>
          <button
            type="button"
            onClick={() => {
              setFriendsOpen(true);
              setOpen(false);
            }}
            className="flex w-full p-[0.5rem_1rem] bg-transparent border-0 text-left text-[0.85rem] cursor-pointer text-ink font-[inherit] items-center justify-between"
          >
            Friends <FriendRequestBadge app={app} />
          </button>
          {children}
          <button
            type="button"
            onClick={handleSignOut}
            className="block w-full p-[0.5rem_1rem] bg-transparent border-0 text-left text-[0.85rem] cursor-pointer text-ink font-[inherit]"
          >
            Sign out
          </button>
          <button
            type="button"
            disabled={deletePending}
            onClick={handleDelete}
            className="block w-full p-[0.5rem_1rem] bg-transparent border-0 text-left text-[0.85rem] cursor-pointer text-danger font-[inherit]"
          >
            {deletePending ? 'Deleting...' : 'Delete account'}
          </button>
          {deleteError && (
            <p role="alert" className="px-4 py-2 text-sm text-danger">
              {deleteError}
            </p>
          )}
        </div>
      )}
      <Modal
        open={friendsOpen}
        onClose={() => setFriendsOpen(false)}
        title="Friends"
        maxWidth={420}
      >
        <FriendsList app={app} />
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProfilePage
// ---------------------------------------------------------------------------

export interface ProfilePageProps {
  app: FreeAppStore;
  showThemeToggle?: boolean;
  /** App-specific settings, rendered after the built-in account sections. */
  children?: ReactNode;
  /** Names the About section at the bottom ("About Notes"). */
  appName?: string | undefined;
  /**
   * What the app is, shown in the About section at the very bottom, above the
   * link to the app's FreeAppStore listing. An app's About belongs here, never
   * on its own page or nav item.
   */
  about?: ReactNode;
  /**
   * `true` when the app uses accounts: adds the Account section (sign in with
   * GitHub or Google, identity, friends, API keys, sign out, delete account).
   * Default `false`.
   */
  signIn?: boolean;
  /** The app's declared preferences, rendered first and saved on the device. */
  settings?: SettingDefinition[];
}

/** How to install, worded for this device, and where its data lives. */
function InstallAppSection() {
  const standalone = useStandalone();
  const state = useSyncExternalStore(subscribePwaInstall, getPwaInstallState, () => 'unavailable');
  const [error, setError] = useState(false);
  const host = typeof window === 'undefined' ? '' : window.location.host;
  const guide = installGuide();
  const linkClass = 'text-[0.9rem] font-semibold text-accent underline';
  return (
    <ProfileSection title="Install" id="install">
      {standalone ? (
        <p className="m-0 mb-3 text-ink">Installed on this device.</p>
      ) : (
        <>
          {state !== 'unavailable' && (
            <button
              type="button"
              disabled={state === 'prompting'}
              className="w-full min-h-11 p-3 mb-3 rounded border border-line bg-panel text-ink font-semibold"
              onClick={() => {
                setError(false);
                void requestPwaInstall().then(
                  (opened) => setError(!opened),
                  () => setError(true),
                );
              }}
            >
              {state === 'prompting' ? 'Opening install…' : 'Install app'}
            </button>
          )}
          {error && (
            <p role="status" className="m-0 mb-3 text-muted">
              Couldn’t open installation. Try your browser’s install menu.
            </p>
          )}
          <ProfileLabel>{guide.label}</ProfileLabel>
          <p className="m-0 text-ink">{guide.steps}</p>
          {guide.after && <p className="mt-2 mb-0 text-muted">{guide.after(host)}</p>}
          <a
            href="https://freeappstore.online/install"
            target="_blank"
            rel="noopener noreferrer"
            className={`mt-3 mb-3 inline-block ${linkClass}`}
          >
            Steps for other devices
          </a>
        </>
      )}
      <a
        href="https://freeappstore.online/your-data"
        target="_blank"
        rel="noopener noreferrer"
        className={`block ${linkClass}`}
      >
        Where your data is kept, and when it’s deleted
      </a>
    </ProfileSection>
  );
}

/**
 * The one Settings page: app preferences, Appearance, Install, Account (only
 * when `signIn`), About.
 */
export function ProfilePage({
  app,
  showThemeToggle = true,
  children,
  appName,
  about,
  signIn = false,
  settings,
}: ProfilePageProps) {
  const { user, loading, signOut, deleteAccount } = useAuth(app);
  const { preference, setPreference } = useTheme();
  const { size: textSize, setSize: setTextSize } = useTextSize();
  const [friendsOpen, setFriendsOpen] = useState(false);
  const {
    pending: deletePending,
    error: deleteError,
    remove: handleDelete,
  } = useAccountDeletion(deleteAccount);

  if (loading) {
    return <div className="p-8 text-center text-muted">Loading...</div>;
  }

  const themeOptions: Array<{ value: 'light' | 'dark' | 'system'; label: string }> = [
    { value: 'system', label: 'System' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];

  return (
    <div className="w-full max-w-120 m-[0_auto] p-[2rem_1rem]">
      <PageHeader title="Settings" />

      {settings && settings.length > 0 && (
        <ProfileSection title="Preferences">
          <div className="flex flex-col gap-5">
            {settings.map((def) => (
              <SettingField key={def.key} appId={app.appId} def={def} />
            ))}
          </div>
        </ProfileSection>
      )}

      {children}

      {/* Appearance */}
      <ProfileSection title="Appearance">
        {showThemeToggle && (
          <>
            <ProfileLabel>Theme</ProfileLabel>
            <div className="flex flex-wrap gap-2 mb-4">
              {themeOptions.map((opt) => (
                <ToggleButton
                  key={opt.value}
                  active={preference === opt.value}
                  onClick={() => setPreference(opt.value)}
                >
                  {opt.label}
                </ToggleButton>
              ))}
            </div>
          </>
        )}
        <ProfileLabel>Text Size</ProfileLabel>
        <div className="flex flex-wrap gap-2">
          {TEXT_SIZES.map((opt) => (
            <ToggleButton
              key={opt.value}
              active={textSize === opt.value}
              onClick={() => setTextSize(opt.value)}
            >
              {opt.label}
            </ToggleButton>
          ))}
        </div>
      </ProfileSection>

      <InstallAppSection />

      {signIn && (
        <ProfileSection title="Account" id="account">
          {!user ? (
            <>
              <p className="text-muted mb-4">Sign in to sync your account across devices.</p>
              <div className="flex flex-col gap-3">
                <SignInButton app={app} provider="github" />
                <SignInButton app={app} provider="google" />
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-4 mb-6">
                <div className="shrink-0">
                  <Avatar user={user} size={64} />
                </div>
                <div className="min-w-0">
                  <div className="[overflow-wrap:anywhere] text-[1.25rem] font-bold text-ink-strong">
                    {user.login}
                  </div>
                  <div className="text-[0.85rem] text-muted">FreeAppStore account</div>
                </div>
              </div>
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  onClick={() => setFriendsOpen(true)}
                  className="w-full p-3 rounded border border-line bg-panel text-ink text-[0.9rem] font-semibold cursor-pointer font-[inherit] flex items-center justify-between"
                >
                  Manage Friends <FriendRequestBadge app={app} />
                </button>
                <button
                  type="button"
                  onClick={() => app.keys.manage()}
                  className="w-full p-3 rounded border border-line bg-panel text-ink text-[0.9rem] font-semibold cursor-pointer font-[inherit]"
                >
                  Manage API Keys
                </button>
                <button
                  type="button"
                  onClick={signOut}
                  className="w-full p-3 rounded border border-line bg-panel text-ink text-[0.9rem] font-semibold cursor-pointer font-[inherit]"
                >
                  Sign out
                </button>
              </div>
              <div className="border border-danger rounded p-5 mt-5">
                <div className="text-[0.9rem] font-bold text-danger mb-2">Danger zone</div>
                <p className="text-[0.85rem] text-muted mb-3">
                  Permanently delete your account and all data across all apps.
                </p>
                <button
                  type="button"
                  disabled={deletePending}
                  onClick={handleDelete}
                  className="p-[0.5rem_1rem] rounded-sm border border-danger bg-transparent text-danger text-[0.85rem] font-semibold cursor-pointer font-[inherit]"
                >
                  {deletePending ? 'Deleting...' : 'Delete account'}
                </button>
                {deleteError && (
                  <p role="alert" className="mt-3 text-danger">
                    {deleteError}
                  </p>
                )}
              </div>
            </>
          )}
        </ProfileSection>
      )}

      <ProfileSection title={appName ? `About ${appName}` : 'About'}>
        {about && <div className="text-[0.9rem] text-ink mb-3">{about}</div>}
        <a
          href={`https://freeappstore.online/apps/${encodeURIComponent(app.appId)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[0.9rem] font-semibold text-accent underline"
        >
          {appName ?? 'This app'} on FreeAppStore
        </a>
      </ProfileSection>

      <Modal
        open={friendsOpen}
        onClose={() => setFriendsOpen(false)}
        title="Friends"
        maxWidth={420}
      >
        <FriendsList app={app} />
      </Modal>
    </div>
  );
}

function ProfileSection({
  title,
  id,
  children,
}: {
  title: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <div id={id} className="bg-panel border border-line rounded p-5 mb-4">
      <div className="text-[0.9rem] font-bold mb-3 text-ink">{title}</div>
      {children}
    </div>
  );
}

function ProfileLabel({ children }: { children: ReactNode }) {
  return <div className="text-[0.75rem] font-semibold text-muted mb-[0.35rem]">{children}</div>;
}

function ToggleButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={[
        'flex-[1_0_auto] min-h-[44px] whitespace-nowrap',
        'p-2',
        'rounded-sm',
        active ? 'border-2 border-accent' : 'border border-line',
        active ? 'bg-accent-soft' : 'bg-transparent',
        active ? 'text-accent' : 'text-muted',
        active ? 'font-bold' : 'font-medium',
        'text-[0.85rem]',
        'cursor-pointer',
        'font-[inherit]',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </button>
  );
}

const FIELD_INPUT =
  'w-full min-h-11 p-2 rounded-sm border border-line bg-transparent text-ink font-[inherit]';

/** One declared setting, bound to its saved value. */
function SettingField({ appId, def }: { appId: string; def: SettingDefinition }) {
  const [value, setValue] = useSettingValue(appId, def);
  const id = `fas-setting-${def.key}`;
  const hint = def.description ? (
    <p id={`${id}-hint`} className="text-[0.8rem] text-muted mt-1">
      {def.description}
    </p>
  ) : null;
  const described = def.description ? `${id}-hint` : undefined;

  if (def.type === 'toggle') {
    return (
      <div>
        <div className="flex items-center justify-between gap-3">
          <span id={`${id}-label`} className="text-[0.9rem] font-semibold text-ink">
            {def.label}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={value === true}
            aria-labelledby={`${id}-label`}
            aria-describedby={described}
            onClick={() => setValue(value !== true)}
            className={[
              'min-h-11 min-w-16 rounded-full border px-3 text-[0.85rem] font-semibold cursor-pointer font-[inherit]',
              value === true
                ? 'border-2 border-accent bg-accent-soft text-accent'
                : 'border-line bg-transparent text-muted',
            ].join(' ')}
          >
            {value === true ? 'On' : 'Off'}
          </button>
        </div>
        {hint}
      </div>
    );
  }

  if (def.type === 'select') {
    return (
      <div>
        <ProfileLabel>{def.label}</ProfileLabel>
        <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">{def.label}</legend>
          {settingOptions(def).map((opt) => (
            <ToggleButton
              key={opt.value}
              active={value === opt.value}
              onClick={() => setValue(opt.value)}
            >
              {opt.label}
            </ToggleButton>
          ))}
        </fieldset>
        {hint}
      </div>
    );
  }

  if (def.type === 'text') {
    return (
      <div>
        <label htmlFor={id} className="block text-[0.75rem] font-semibold text-muted mb-[0.35rem]">
          {def.label}
        </label>
        <input
          id={id}
          type="text"
          value={String(value)}
          placeholder={def.placeholder}
          aria-describedby={described}
          onChange={(e) => setValue(e.target.value)}
          className={FIELD_INPUT}
        />
        {hint}
      </div>
    );
  }

  const slider = def.type === 'slider';
  return (
    <div>
      <label htmlFor={id} className="block text-[0.75rem] font-semibold text-muted mb-[0.35rem]">
        {def.label}
        {slider ? <span className="ml-2 text-ink">{String(value)}</span> : null}
      </label>
      <input
        id={id}
        type={slider ? 'range' : 'number'}
        value={Number(value)}
        min={def.min}
        max={def.max}
        step={def.step}
        aria-describedby={described}
        onChange={(e) => {
          const next = e.target.valueAsNumber;
          if (Number.isFinite(next)) setValue(next);
        }}
        className={slider ? 'w-full min-h-11 accent-accent' : FIELD_INPUT}
      />
      {hint}
    </div>
  );
}

export interface SignInPromptProps {
  app: FreeAppStore;
  /** What needs the account, e.g. "report this app". Default: "continue". */
  action?: string;
  /** Client-side navigation, as on Shell. Without it the link is an ordinary link. */
  onNavigate?: (href: string) => void;
}

/**
 * In-place prompt for a feature that needs an account. Shows nothing when the
 * user is signed in. It links to Settings → Account, never to the topbar.
 */
export function SignInPrompt({ app, action = 'continue', onNavigate }: SignInPromptProps) {
  const { user, loading } = useAuth(app);
  const [currentLocation] = useCurrentLocation();
  if (loading || user) return null;
  const href = `/settings?returnTo=${encodeURIComponent(currentLocation)}#account`;
  return (
    <p role="status" className="text-muted">
      Sign in to {action}.{' '}
      <a
        href={href}
        className="text-accent underline"
        onClick={(event) => {
          if (!onNavigate || !canFollowLink(event, href)) return;
          event.preventDefault();
          onNavigate(href);
        }}
      >
        Open Settings to sign in
      </a>
    </p>
  );
}
