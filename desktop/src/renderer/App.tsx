import {
  Badge,
  ConfirmDialog,
  EmptyState,
  ProgressBar,
  SearchInput,
  TextSizeToggle,
  ThemeToggle,
} from '@freeappstore/sdk/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { encode } from 'uqr';
import { CATEGORIES } from '../main/categories.js';
import type { GenerationBacklog as Backlog, BacklogFilters, PairCode } from '../main/device.js';
import type {
  ClientId,
  ClientStatus,
  ContributeMode,
  ContributeWhen,
  DesktopContribute,
  DesktopState,
  HistoryItem,
  MyApp,
  OpenApp,
  Project,
  PublishState,
  RegistryApp,
} from './desktop.js';

type Page = 'home' | 'publish' | 'contribute' | 'activity' | 'account' | 'whats-new';
const PAGES: { id: Page; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'publish', label: 'Publish' },
  { id: 'contribute', label: 'Contribute' },
  { id: 'activity', label: 'Activity' },
];

const desktop = window.fasDesktop;

const button =
  'inline-flex min-w-0 max-w-full items-center justify-center gap-2 rounded-card px-4 py-2 text-sm font-semibold cursor-pointer border disabled:opacity-50 disabled:cursor-not-allowed';
const primary = `${button} bg-accent text-paper border-accent hover:bg-accent-hover`;
const secondary = `${button} bg-panel text-ink border-line hover:border-line-strong`;

export function App() {
  const [page, setPage] = useState<Page>('home');
  const [profileSection, setProfileSection] = useState('profile-settings');
  useEffect(() => {
    if (page === 'account') document.getElementById(profileSection)?.scrollIntoView();
  }, [page, profileSection]);
  const [state, setState] = useState<DesktopState | null>(null);

  useEffect(() => {
    void desktop.state().then(setState);
    desktop.onState(setState);
  }, []);

  return (
    <div className="min-h-dvh flex flex-col">
      <header className="border-b border-line bg-panel">
        <div className="mx-auto max-w-5xl flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3">
          <div className="flex items-center gap-2">
            <img src="./favicon.svg?v=2026-11-18" alt="" width={32} height={32} />
            <div className="leading-tight">
              <div className="font-extrabold text-ink-strong">
                Free<span className="text-accent">App</span>Store
              </div>
              <div className="text-xs text-muted">Desktop</div>
            </div>
          </div>
          <nav aria-label="Main" className="flex min-w-0 flex-wrap gap-1">
            {PAGES.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-current={page === p.id ? 'page' : undefined}
                onClick={() => setPage(p.id)}
                className={`rounded-control px-3 py-1.5 text-sm font-semibold cursor-pointer ${
                  page === p.id ? 'bg-accent-soft text-accent' : 'text-muted hover:text-ink'
                }`}
              >
                {p.label}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
            {state && (
              <button
                type="button"
                data-testid="profile-summary"
                aria-current={page === 'account' ? 'page' : undefined}
                onClick={() => {
                  setProfileSection('profile-settings');
                  setPage('account');
                }}
                className="flex items-center gap-2 rounded-control px-2 py-1 text-sm font-semibold cursor-pointer text-ink hover:bg-accent-soft"
              >
                {state.profile ? (
                  <>
                    <Avatar profile={state.profile} size="h-7 w-7" />
                    <span className="max-w-40 truncate">{state.profile.user.name}</span>
                  </>
                ) : (
                  'Profile'
                )}
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-5 py-8">
        {state && page !== 'whats-new' && (
          <UpdateBanner state={state} openWhatsNew={() => setPage('whats-new')} />
        )}
        {!state ? null : page === 'home' ? (
          <>
            <QuickAccess
              store={state.store}
              openStore={() =>
                document.getElementById('all-apps')?.scrollIntoView({ behavior: 'smooth' })
              }
            />
            <div id="all-apps">
              <Store store={state.store} />
            </div>
          </>
        ) : page === 'publish' ? (
          <Publish state={state.publish} />
        ) : page === 'whats-new' ? (
          <WhatsNew state={state} />
        ) : page === 'contribute' ? (
          <Contribute
            state={state.contribute}
            openSettings={() => {
              setProfileSection('generation-preferences');
              setPage('account');
            }}
          />
        ) : page === 'account' ? (
          <>
            <h1 id="profile-settings" className="mt-0 mb-6 text-3xl font-extrabold">
              Profile & settings
            </h1>
            <nav aria-label="Profile settings" className="mb-6 flex flex-wrap gap-2">
              <button
                type="button"
                className={secondary}
                onClick={() => {
                  setProfileSection('ai-settings');
                  document.getElementById('ai-settings')?.scrollIntoView();
                }}
              >
                AI connections
              </button>
              {state.contribute.connected && (
                <button
                  type="button"
                  className={secondary}
                  onClick={() => {
                    setProfileSection('generation-preferences');
                    document.getElementById('generation-preferences')?.scrollIntoView();
                  }}
                >
                  Generation preferences
                </button>
              )}
            </nav>
            <Account state={state} />
            <Section title="Appearance">
              <div className="flex flex-wrap gap-3">
                <ThemeToggle />
                <TextSizeToggle />
              </div>
            </Section>
            <div id="ai-settings">
              <ConnectionSettings state={state} openStore={() => setPage('home')} />
            </div>
            {state.contribute.connected && (
              <div id="generation-preferences">
                <Section title="Generation preferences">
                  <ContributeConditions when={state.contribute.when} />
                  <VoiceModels state={state.contribute} />
                </Section>
              </div>
            )}
            <About state={state} openWhatsNew={() => setPage('whats-new')} />
          </>
        ) : (
          <Activity state={state} />
        )}
      </main>
    </div>
  );
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-4">
        <h2 className="m-0 text-xl font-bold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

const card = 'min-w-0 max-w-full rounded-card border border-line bg-panel shadow-surface';

function ConnectionSettings({ state, openStore }: { state: DesktopState; openStore: () => void }) {
  return (
    <>
      <h2 className="mt-0 mb-2 text-xl font-bold">AI connections</h2>
      <p className="mt-0 mb-8 text-muted max-w-2xl">
        Apps that allow AI access offer tools to AI apps on this computer, such as Claude. The
        connection stays on this computer. Your AI app receives the tool results and may send them
        to its model provider.
      </p>

      <Status state={state} />
      <Clients />
      <ManualSetup state={state} />

      <Section
        title="Connected apps"
        aside={<span className="text-sm text-muted">{state.openApps.length} open</span>}
      >
        {state.openApps.length === 0 ? (
          <div className={card}>
            <EmptyState
              title="No apps connected"
              message="Open an app from the Store, or open it in your browser and turn on Allow AI access."
              action={
                <button type="button" className={primary} onClick={openStore}>
                  Browse the Store
                </button>
              }
            />
          </div>
        ) : (
          <ul className="m-0 p-0 list-none grid gap-3">
            {state.openApps.map((app) => (
              <ConnectedApp key={`${app.source}:${app.appId}:${app.title}`} app={app} />
            ))}
          </ul>
        )}
        <p className="mt-3 mb-0 text-xs text-muted">
          Apps opened here keep their own local data, separate from your browser. To work on what
          you have in the browser, open the app there and turn on Allow AI access.
        </p>
      </Section>
    </>
  );
}

function QuickAccess({
  store,
  openStore,
}: {
  store: DesktopState['store'];
  openStore: () => void;
}) {
  const [apps, setApps] = useState<RegistryApp[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const hasApps = store.recent.length > 0 || store.favorites.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly reloads the catalogue.
  useEffect(() => {
    if (!hasApps) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setFailed(false);
    desktop
      .registry()
      .then(
        ({ apps }) => {
          if (active) setApps(apps);
        },
        () => {
          if (active) setFailed(true);
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refresh, hasApps]);
  const byId = new Map(apps.map((app) => [app.id, app]));
  const favourites = store.favorites.flatMap((id) => byId.get(id) ?? []);
  const recent = store.recent
    .filter((id) => !store.favorites.includes(id))
    .flatMap((id) => byId.get(id) ?? [])
    .slice(0, 6);
  const row = (title: string, items: RegistryApp[]) =>
    items.length > 0 && (
      <div className="min-w-0">
        <h3 className="text-base font-bold mb-3">{title}</h3>
        <ul className="m-0 p-0 list-none grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {items.map((app) => (
            <li key={app.id} className={`${card} flex items-center gap-2 p-3`}>
              <button
                type="button"
                className="min-w-0 flex-1 text-left font-semibold cursor-pointer"
                onClick={() => desktop.openApp(app.id)}
                aria-label={`Open ${app.name}`}
              >
                {app.icon && (
                  <span aria-hidden="true" className="mr-2">
                    {decodeIcon(app.icon)}
                  </span>
                )}
                {app.name}
              </button>
              <button
                type="button"
                className="shrink-0 p-2 cursor-pointer text-warning"
                aria-label={`${store.favorites.includes(app.id) ? 'Unfavourite' : 'Favourite'} ${app.name}`}
                aria-pressed={store.favorites.includes(app.id)}
                onClick={() => desktop.setFavorite(app.id, !store.favorites.includes(app.id))}
              >
                {store.favorites.includes(app.id) ? '★' : '☆'}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <Section
      title="Quick access"
      aside={
        <button type="button" className={secondary} onClick={openStore}>
          Browse all apps
        </button>
      }
    >
      <p className="text-sm text-muted">
        Your favourites and recently opened apps, saved on this computer.
      </p>
      {loading ? (
        <p role="status">Loading your apps…</p>
      ) : failed ? (
        <div role="alert">
          Couldn't load your apps.{' '}
          <button type="button" className={secondary} onClick={() => setRefresh((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : (
        <>
          {row('Favourites', favourites)}
          {row('Recently used', recent)}
          {store.recent.length > 0 && (
            <button
              type="button"
              className={`${secondary} mt-3`}
              onClick={() => desktop.clearRecent()}
            >
              Clear recently used
            </button>
          )}
          {!favourites.length && !recent.length && (
            <p>
              Star an app in the catalogue to keep it here. Apps you open also appear here
              automatically.
            </p>
          )}
        </>
      )}
    </Section>
  );
}

/** On / paused, with Pause and Resume, and Open at login (#815). */
function Status({ state }: { state: DesktopState }) {
  const on = !state.paused && !state.serverError;
  return (
    <section className={`${card} mb-8 p-5`} aria-label="Status">
      {state.serverError && (
        <p
          role="alert"
          className="mt-0 mb-4 rounded-control bg-danger-soft text-danger p-3 text-sm"
        >
          {state.serverError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <span
          aria-hidden="true"
          className={`h-3 w-3 shrink-0 rounded-full ${on ? 'bg-success' : 'bg-warning'}`}
        />
        <div className="min-w-0 flex-1">
          <div data-testid="status" className="text-lg font-bold text-ink-strong">
            {state.paused ? 'AI access is paused' : 'AI access is on'}
          </div>
          <div className="text-sm text-muted">
            {state.paused
              ? 'AI apps get an error until you resume. Your apps keep working as usual.'
              : 'FreeAppStore runs in the background from the menu bar. Closing this window keeps it on.'}
          </div>
        </div>
        <button
          type="button"
          className={state.paused ? primary : secondary}
          onClick={() => desktop.setPaused(!state.paused)}
        >
          {state.paused ? 'Resume AI access' : 'Pause AI access'}
        </button>
      </div>
      {state.updates.storeManaged ? (
        <p className="mt-4 pt-4 border-t border-line text-sm text-muted">
          Manage opening at login in Windows Settings › Apps › Startup.
        </p>
      ) : (
        <label className="mt-4 pt-4 border-t border-line flex items-center gap-3 text-sm cursor-pointer">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
            checked={state.openAtLogin}
            onChange={(event) => desktop.setOpenAtLogin(event.target.checked)}
          />
          <span>
            <span className="font-semibold text-ink">Open at login</span>
            <span className="text-muted">
              {' '}
              — start FreeAppStore in the background when you log in
            </span>
          </span>
        </label>
      )}
    </section>
  );
}

/** One-click Connect / Disconnect for Claude Code and Claude Desktop (#815). */
function Clients() {
  const [clients, setClients] = useState<ClientStatus[] | null>(null);
  const [busy, setBusy] = useState<ClientId | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void desktop.clients().then(setClients);
  }, []);

  const toggle = async (client: ClientStatus) => {
    setBusy(client.id);
    setError(null);
    try {
      setClients(await desktop.setConnected(client.id, !client.connected));
    } catch (e) {
      const message = String((e as Error).message ?? e).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        '',
      );
      setError(
        `${client.connected ? 'Disconnecting' : 'Connecting'} ${client.name} failed: ${message}`,
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section title="Connect your AI">
      <ul className={`${card} m-0 p-0 list-none divide-y divide-line`}>
        {(clients ?? []).map((client) => (
          <li
            key={client.id}
            data-testid={`client-${client.id}`}
            className="flex flex-wrap items-center gap-4 p-5"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-ink-strong">{client.name}</span>
                <Badge
                  variant={client.connected ? 'success' : client.detected ? 'default' : 'warning'}
                >
                  {client.connected ? 'Connected' : client.detected ? 'Not connected' : 'Not found'}
                </Badge>
              </div>
              <div className="mt-1 text-sm text-muted">{client.detail}</div>
            </div>
            <button
              type="button"
              className={client.connected ? secondary : primary}
              disabled={busy !== null || (!client.detected && !client.connected)}
              onClick={() => toggle(client)}
            >
              {busy === client.id ? 'Working…' : client.connected ? 'Disconnect' : 'Connect'}
            </button>
          </li>
        ))}
        {!clients && <li className="p-5 text-sm text-muted">Looking for AI apps…</li>}
      </ul>
      {error && (
        <p
          role="alert"
          className="mt-3 mb-0 rounded-control bg-danger-soft text-danger p-3 text-sm"
        >
          {error}
        </p>
      )}
      <p className="mt-3 mb-0 text-xs text-muted">
        Connect adds FreeAppStore to that app's MCP servers; nothing else in its settings changes.
        Start a new Claude Code session, or quit and reopen Claude Desktop, to use it.
      </p>
    </Section>
  );
}

/** Local MCP instructions for clients without a one-click integration. */
function ManualSetup({ state }: { state: DesktopState }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copy = async (field: Parameters<typeof desktop.copySetup>[0], label: string) => {
    try {
      await desktop.copySetup(field);
      setCopied(label);
      setError(null);
    } catch {
      setError('Could not copy. Try again.');
    }
  };
  return (
    <Section title="Connect any AI via MCP">
      <div className={`${card} p-5`}>
        <p className="mt-0 mb-4 text-sm">
          Use an AI app or agent running on this computer that supports local MCP servers. The model
          it uses can vary; the AI app needs the MCP connection settings below. A hosted chat
          website cannot connect directly to this computer's local server.
        </p>
        <h3 className="mt-0 mb-2 font-bold">1. Add a local MCP server in your AI app</h3>
        <p className="mt-0 mb-3 text-sm">
          Look for Settings → Tools, Integrations or MCP → Add server. Name it{' '}
          <span className="font-code">freeappstore-desktop</span>. Choose one connection method:
        </p>
        <details open className="rounded-control border border-line p-4">
          <summary className="cursor-pointer font-semibold">HTTP — URL and access token</summary>
          <dl className="my-4 text-sm space-y-3">
            <div>
              <dt className="font-semibold">Transport</dt>
              <dd className="m-0">Streamable HTTP (sometimes called HTTP)</dd>
            </div>
            <div>
              <dt className="font-semibold">Server URL</dt>
              <dd className="m-0 break-all font-code">{state.mcpUrl}</dd>
            </div>
            <div>
              <dt className="font-semibold">Authentication</dt>
              <dd className="m-0">
                Choose Bearer token and paste the copied token. If your app asks for headers, add{' '}
                <span className="font-code">Authorization</span> and paste the copied header value,
                which includes <span className="font-code">Bearer </span> before the token.
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => copy('url', 'Server URL')}>
              Copy URL
            </button>
            <button
              type="button"
              className={secondary}
              onClick={() => copy('token', 'Access token')}
            >
              Copy token
            </button>
            <button
              type="button"
              className={secondary}
              onClick={() => copy('header', 'Authorization header value')}
            >
              Copy header value
            </button>
          </div>
          <p className="mt-3 mb-0 text-xs text-muted">
            Keep FreeAppStore running. The token allows access to apps with AI access enabled; paste
            it only into your trusted local AI client's settings.
          </p>
        </details>
        <details className="mt-3 rounded-control border border-line p-4">
          <summary className="cursor-pointer font-semibold">
            stdio — command or JSON configuration
          </summary>
          <p className="my-3 text-sm">
            For clients that launch a local command, use this configuration. Merge the{' '}
            <span className="font-code">freeappstore-desktop</span> entry into your existing{' '}
            <span className="font-code">mcpServers</span> section, keeping your other servers. If
            your client uses a form or another format, transfer the command, arguments and
            environment variables below and select stdio.
          </p>
          <pre
            data-testid="stdio-config"
            className="my-3 whitespace-pre-wrap break-all rounded-control bg-panel-alt border border-line p-3 font-code text-sm"
          >
            {state.stdioConfig}
          </pre>
          <button
            type="button"
            className={secondary}
            onClick={() => copy('stdio', 'stdio configuration')}
          >
            Copy stdio configuration
          </button>
          <p className="mt-3 mb-0 text-xs text-muted">
            This configuration is specific to this computer. It starts FreeAppStore if needed and
            reads its current token automatically; no token is saved in your AI client's config.
          </p>
        </details>
        <p role="status" className="my-3 text-sm text-muted">
          {copied ? `${copied} copied.` : 'Access token hidden; use a copy button when needed.'}
        </p>
        {error && (
          <p role="alert" className="my-3 text-sm text-danger">
            {error}
          </p>
        )}
        <h3 className="mt-5 mb-2 font-bold">2. Save, reconnect and try it</h3>
        <p className="mt-0 mb-3 text-sm">
          Save the server, then reconnect or restart your AI app. Open a FreeAppStore app and enable
          Allow AI access if asked. Check that AI access is on above, then ask your AI:
        </p>
        <blockquote className="mx-0 my-3 border-l-2 border-accent pl-4 text-sm">
          Use FreeAppStore to list my open apps.
        </blockquote>
        <p className="mt-0 mb-3 text-sm">
          Your AI should call <span className="font-code">list_open_apps</span>. An empty list means
          it connected, but no apps are sharing tools yet. Check Activity for tool calls.
        </p>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold">
            Connection help and token settings
          </summary>
          <ul className="pl-5 space-y-2">
            <li>
              Cannot connect: keep FreeAppStore open and use the exact URL above on this computer.
            </li>
            <li>
              Unauthorized: copy the current token or header value again. A header value needs the
              Bearer prefix.
            </li>
            <li>AI access paused: resume AI access in your profile or in the menu bar.</li>
            <li>
              No MCP or local server settings: use a client that supports local HTTP or stdio MCP.
              Model choice alone does not add MCP support.
            </li>
          </ul>
          <p>
            Regenerating the token disconnects manually configured HTTP clients until you update
            their token. stdio clients and the Connect buttons above use the new token
            automatically.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => desktop.regenerateToken()}>
              Regenerate token
            </button>
            <button
              type="button"
              className={secondary}
              onClick={() => copy('claude', 'Claude Code command')}
            >
              Copy Claude Code command
            </button>
          </div>
        </details>
      </div>
    </Section>
  );
}

function ConnectedApp({ app }: { app: OpenApp }) {
  return (
    <li className={`${card} p-4`}>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <span className="font-bold text-ink-strong">{app.title || app.appId}</span>
        <span className="font-code text-xs text-muted">{app.appId}</span>
        <Badge variant={app.source === 'desktop' ? 'accent' : 'default'}>
          {app.source === 'desktop' ? 'Desktop window' : 'Browser tab'}
        </Badge>
      </div>
      <ul className="m-0 p-0 list-none grid gap-1 text-sm">
        {app.tools.map((tool) => (
          <li key={tool.name}>
            <span className="font-code text-ink">{tool.name}</span>
            <span className="text-muted"> — {tool.description}</span>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** Registry icons are HTML entities such as `&#127463;`. */
const decodeIcon = (icon = '') =>
  icon.replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, code: string) =>
    String.fromCodePoint(Number.parseInt(code, hex ? 16 : 10)),
  );

const SORTS = {
  newest: 'Newest',
  popular: 'Most popular',
  az: 'A–Z',
  category: 'Category',
} as const;
type Sort = keyof typeof SORTS;
const SORT_KEY = 'fas-desktop-store-sort';
const LAST = '\uffff';
const isSort = (value: string | null): value is Sort => !!value && value in SORTS;
const byName = (a: RegistryApp, b: RegistryApp) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/** The storefront's orders (#834): apps without a date, votes or category go last, ties by name. */
function sortApps(apps: RegistryApp[], sort: Sort, votes: Record<string, number>) {
  const compare: Record<Sort, (a: RegistryApp, b: RegistryApp) => number> = {
    newest: (a, b) => (b.published ?? '').localeCompare(a.published ?? ''),
    popular: (a, b) => (votes[b.id] ?? 0) - (votes[a.id] ?? 0),
    az: () => 0,
    category: (a, b) => (a.category ?? LAST).localeCompare(b.category ?? LAST),
  };
  return [...apps].sort((a, b) => compare[sort](a, b) || byName(a, b));
}

const CATEGORY_KEY = 'fas-desktop-store-category';
/** Voting needs a storefront sign-in, which the desktop's device credential isn't (#840): vote in the browser. */
const voteUrl = (id: string) => `https://freeappstore.online/?app=${encodeURIComponent(id)}`;

function AppIcon({ app }: { app: RegistryApp }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-xl"
      // Dynamic: each app's own icon colour from the registry.
      style={{ backgroundColor: app.iconBg }}
    >
      {decodeIcon(app.icon)}
    </span>
  );
}

/**
 * Apps from registry.json (#834), with category chips, a Recent row of apps opened on this computer and
 * starred favourites first (#840). Recent and favourites live in the main process's settings, on this computer.
 */
function Store({ store }: { store: DesktopState['store'] }) {
  const [apps, setApps] = useState<RegistryApp[] | null>(null);
  const [votes, setVotes] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>(() => {
    const saved = localStorage.getItem(SORT_KEY);
    return isSort(saved) ? saved : 'newest';
  });
  const [category, setCategory] = useState(() => localStorage.getItem(CATEGORY_KEY) ?? '');

  useEffect(() => {
    desktop
      .registry()
      .then((registry) => {
        setApps(registry.apps);
        setVotes(registry.votes);
      })
      .catch(() => setError("Couldn't load the Store. Check your connection and try again."));
  }, []);

  const chooseSort = (value: string) => {
    if (!isSort(value)) return;
    setSort(value);
    localStorage.setItem(SORT_KEY, value);
  };
  const chooseCategory = (value: string) => {
    setCategory(value);
    localStorage.setItem(CATEGORY_KEY, value);
  };

  const categories = [...new Set((apps ?? []).flatMap((app) => app.category ?? []))].sort();
  const active = categories.includes(category) ? category : '';
  const favorites = new Set(store.favorites);
  const q = query.trim().toLowerCase();
  const shown = sortApps(
    (apps ?? []).filter(
      (app) =>
        (!active || app.category === active) &&
        (!q ||
          `${app.name} ${app.category ?? ''} ${app.description ?? ''}`.toLowerCase().includes(q)),
    ),
    sort,
    votes,
  ).sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)));
  const chip = (value: string, label: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={active === value}
      onClick={() => chooseCategory(value)}
      className={`rounded-full border px-3 py-1 text-sm font-semibold cursor-pointer ${
        active === value
          ? 'border-accent bg-accent-soft text-accent'
          : 'border-line bg-panel text-muted hover:text-ink'
      }`}
    >
      {label}
    </button>
  );

  return (
    <Section
      title="All apps"
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-muted">
            Sort
            <select
              value={sort}
              onChange={(e) => chooseSort(e.target.value)}
              className="rounded-control border border-line bg-panel px-2 py-1 text-sm text-ink cursor-pointer"
            >
              {(Object.keys(SORTS) as Sort[]).map((key) => (
                <option key={key} value={key}>
                  {SORTS[key]}
                </option>
              ))}
            </select>
          </label>
          <SearchInput value={query} onChange={setQuery} placeholder="Search apps" />
        </div>
      }
    >
      {error && <p className="text-danger">{error}</p>}
      {!apps && !error && <p className="text-muted">Loading…</p>}
      {categories.length > 0 && (
        <fieldset className="m-0 mb-4 border-0 p-0 flex flex-wrap gap-2">
          <legend className="sr-only">Category</legend>
          {chip('', 'All')}
          {categories.map((name) => chip(name, name))}
        </fieldset>
      )}
      <ul className="m-0 p-0 list-none grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
        {shown.map((app) => {
          const favorite = favorites.has(app.id);
          const count = votes[app.id] ?? 0;
          return (
            <li key={app.id} data-testid="store-app" className={`${card} p-4 flex flex-col gap-3`}>
              <div className="flex items-center gap-3">
                <AppIcon app={app} />
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-ink-strong truncate">{app.name}</div>
                  {app.category && <div className="text-xs text-muted">{app.category}</div>}
                </div>
                <button
                  type="button"
                  aria-pressed={favorite}
                  aria-label={`Favourite ${app.name}`}
                  title={favorite ? 'Unpin from the top' : 'Pin to the top'}
                  onClick={() => desktop.setFavorite(app.id, !favorite)}
                  className={`shrink-0 bg-transparent border-0 p-1 text-xl leading-none cursor-pointer ${
                    favorite ? 'text-warning' : 'text-muted hover:text-ink'
                  }`}
                >
                  {favorite ? '★' : '☆'}
                </button>
              </div>
              <p className="m-0 text-sm text-muted flex-1">{app.description}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={`${secondary} flex-1`}
                  onClick={() => desktop.openApp(app.id)}
                >
                  Open
                </button>
                <a
                  href={voteUrl(app.id)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Vote for ${app.name} on freeappstore.online (${count} vote${count === 1 ? '' : 's'})`}
                  title="Vote on freeappstore.online"
                  className={`${secondary} no-underline`}
                >
                  <span aria-hidden="true">♥</span> {count}
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000).toLocaleString()} MB`;

/**
 * Contribute (#826): lend this computer to apps that pregenerate narration. Connects with the
 * phone apps' device pairing, then runs in the background, also with this window closed.
 */
function Contribute({
  state,
  openSettings,
}: {
  state: DesktopContribute;
  openSettings: () => void;
}) {
  const api = desktop.contribute;
  const intro = (
    <p className="mt-0 mb-6 text-muted max-w-2xl">
      Lend this computer to apps that pregenerate content with a local model (today: narration). It
      generates a job, the platform checks it, and everyone gets it. It keeps going in the
      background while FreeAppStore runs, with this window closed too.
    </p>
  );
  if (!state.connected)
    return (
      <Section title="Contribute">
        {intro}
        <ConnectCard state={state} />
      </Section>
    );
  return (
    <Section
      title="Contribute"
      aside={
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} onClick={openSettings}>
            Generation settings
          </button>
          <button type="button" className={secondary} onClick={() => api.disconnect()}>
            Disconnect
          </button>
        </div>
      }
    >
      {intro}
      <ContributeStatus state={state} />
      <ContributeApps state={state} />
      <GenerationBacklog state={state} />
      <ContributeHistory state={state} />
      <ContributeTroubleshooting />
    </Section>
  );
}

const MODES: { mode: ContributeMode; label: string }[] = [
  { mode: 'auto', label: 'Auto' },
  { mode: 'run-now', label: 'Run now' },
  { mode: 'off', label: 'Off' },
];
const STATUS: Record<DesktopContribute['status'], string> = {
  running: 'Running',
  idle: 'Waiting',
  paused: 'Paused',
  off: 'Off',
};
const modeChip = (on: boolean) =>
  `rounded-full border px-3 py-1 text-sm font-semibold cursor-pointer ${
    on
      ? 'border-accent bg-accent-soft text-accent'
      : 'border-line bg-panel text-muted hover:text-ink'
  }`;

/**
 * What Contribute is doing, and why not (#830), with its mode: Auto runs whenever the conditions
 * hold, Run now once regardless, Off never until turned on again.
 */
function ContributeStatus({ state }: { state: DesktopContribute }) {
  const { current } = state;
  const label =
    state.status === 'running' && state.runNow ? 'Running (Run now)' : STATUS[state.status];
  return (
    <section className={`${card} mb-6 p-5`} aria-label="Contribute status">
      <div className="flex flex-wrap items-center gap-4">
        <span
          aria-hidden="true"
          className={`h-3 w-3 shrink-0 rounded-full ${
            state.status === 'running'
              ? 'bg-success'
              : state.status === 'idle'
                ? 'bg-line-strong'
                : 'bg-warning'
          }`}
        />
        <div className="min-w-0 flex-1">
          <div data-testid="contribute-status" className="text-lg font-bold text-ink-strong">
            {label}
          </div>
          <div data-testid="contribute-why" className="text-sm text-muted">
            {current ? `${current.appId} · ${current.key}` : (state.message ?? 'Looking for work…')}
          </div>
        </div>
        <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">Mode</legend>
          {MODES.map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              aria-pressed={state.mode === mode}
              className={modeChip(state.mode === mode)}
              onClick={() => desktop.contribute.setMode(mode)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      {current && current.sentences > 0 && (
        <div className="mt-4">
          <ProgressBar
            value={current.sentence}
            max={current.sentences}
            label={`Sentence ${current.sentence} of ${current.sentences}`}
          />
          <p className="mt-1 mb-0 text-xs text-muted">
            {current.charsPerSecond.toFixed(1)} characters per second
          </p>
        </div>
      )}
      <p className="mt-4 mb-0 text-xs text-muted">
        Run now skips activity, schedule and AC-only pauses for one run. CPU pacing and enabled heat
        and minimum-battery protections remain on.
      </p>
      <p className="mt-4 mb-0 text-xs text-muted">
        Since FreeAppStore started: {state.submitted} submitted, {state.skipped} skipped (this
        computer couldn't do them exactly), {state.failed} failed. Each job is checked by the
        platform before anyone hears it.
      </p>
    </section>
  );
}

const field =
  'min-w-0 max-w-full rounded-control border border-line bg-panel px-2 py-1 text-sm text-ink';
const hhmm = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteOf = (value: string) => {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** A number input that saves once edited (on leaving it), so a half-typed number is never applied. */
function NumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      aria-label={label}
      className={`${field} w-20`}
      value={draft ?? value}
      min={min}
      max={max}
      step={step}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== null) onChange(Number(draft) || 0);
        setDraft(null);
      }}
    />
  );
}

/**
 * When Contribute runs in Auto (#830): power, heat, use, CPU, a daily maximum and quiet hours, all
 * decided on this computer. Checked before each job and every second while generating.
 */
function ContributeConditions({ when }: { when: ContributeWhen }) {
  const set = (changes: Partial<ContributeWhen>) => void desktop.contribute.setWhen(changes);
  const row = 'flex flex-wrap items-center gap-3 py-3';
  const name = 'w-44 shrink-0 text-sm font-semibold text-ink';
  const radio = 'flex items-center gap-2 text-sm cursor-pointer';
  const box = 'h-4 w-4 accent-[var(--accent)] cursor-pointer';
  return (
    <section className={`${card} mb-6 p-5`} aria-label="When it runs">
      <h3 className="mt-0 mb-1 text-base font-bold">When it runs</h3>
      <p className="mt-0 mb-2 text-sm text-muted">
        In Auto it waits until these conditions hold. When activity is set to Pause, returning to
        work stops generation, even near the end of a job. Work can be picked up again later.
      </p>
      <button
        type="button"
        className={`${button} mb-2`}
        onClick={() =>
          set({
            cpu: 'quiet',
            inUse: 'pause',
            idleMinutes: 5,
            onBattery: false,
            thermalPause: true,
          })
        }
      >
        Use very quiet settings
      </button>
      <p className="mt-0 mb-2 text-xs text-muted">
        Very quiet uses one CPU thread with long rests, on AC power after 5 idle minutes. The voice
        process requests low operating-system priority. Short CPU bursts are still possible; this is
        not a hard CPU limit. Audio quality and playback speed stay the same.
      </p>
      <div className="divide-y divide-line">
        <div className={row} role="radiogroup" aria-label="Power">
          <span className={name}>Power</span>
          <label className={radio}>
            <input
              type="radio"
              className={box}
              checked={!when.onBattery}
              onChange={() => set({ onBattery: false })}
            />
            On AC power only
          </label>
          <label className={radio}>
            <input
              type="radio"
              className={box}
              checked={when.onBattery}
              onChange={() => set({ onBattery: true })}
            />
            Also on battery, from
          </label>
          <NumberField
            label="Minimum battery (%)"
            value={when.minBattery}
            min={5}
            max={100}
            step={5}
            onChange={(minBattery) => set({ minBattery })}
          />
          <span className="text-sm text-muted">%</span>
        </div>
        <label className={`${row} cursor-pointer`}>
          <span className={name}>Heat</span>
          <input
            type="checkbox"
            className={box}
            checked={when.thermalPause}
            onChange={(event) => set({ thermalPause: event.target.checked })}
          />
          <span className="text-sm">Pause when the computer is hot</span>
        </label>
        <label className={row}>
          <span className={name}>While the computer is in use</span>
          <select
            className={`${field} cursor-pointer`}
            value={when.inUse}
            onChange={(event) => set({ inUse: event.target.value as ContributeWhen['inUse'] })}
          >
            <option value="pause">Pause</option>
            <option value="slower">Run slower</option>
          </select>
        </label>
        <div className={row}>
          <span className={name}>Wait after last activity</span>
          <NumberField
            label="Idle time before generation (minutes)"
            value={when.idleMinutes}
            min={1}
            max={60}
            step={1}
            onChange={(idleMinutes) => set({ idleMinutes })}
          />
          <span className="text-sm text-muted">minutes without keyboard or mouse input</span>
        </div>
        <label className={row}>
          <span className={name}>CPU</span>
          <select
            aria-label="CPU use"
            className={`${field} cursor-pointer`}
            value={when.cpu}
            onChange={(event) => set({ cpu: event.target.value as ContributeWhen['cpu'] })}
          >
            <option value="quiet">Very quiet (1 thread, longest rests)</option>
            <option value="light">Light (1 thread, long rests)</option>
            <option value="balanced">Balanced (2 threads, short rests)</option>
            <option value="full">Full (up to 4 threads, no rests)</option>
          </select>
        </label>
        <div className={row}>
          <span className={name}>Daily maximum</span>
          <NumberField
            label="Daily maximum jobs"
            value={when.dailyJobs}
            min={0}
            max={10_000}
            step={10}
            onChange={(dailyJobs) => set({ dailyJobs })}
          />
          <span className="text-sm text-muted">jobs</span>
          <NumberField
            label="Daily maximum minutes"
            value={when.dailyMinutes}
            min={0}
            max={1440}
            step={15}
            onChange={(dailyMinutes) => set({ dailyMinutes })}
          />
          <span className="text-sm text-muted">minutes (0: no maximum)</span>
        </div>
        <div className={row}>
          <label className={`${name} flex items-center gap-2 cursor-pointer`}>
            <input
              type="checkbox"
              className={box}
              checked={when.quietHours}
              onChange={(event) => set({ quietHours: event.target.checked })}
            />
            Quiet hours
          </label>
          <input
            type="time"
            aria-label="Quiet hours from"
            className={field}
            value={hhmm(when.quietFrom)}
            disabled={!when.quietHours}
            onChange={(event) => set({ quietFrom: minuteOf(event.target.value) })}
          />
          <span className="text-sm text-muted">to</span>
          <input
            type="time"
            aria-label="Quiet hours to"
            className={field}
            value={hhmm(when.quietTo)}
            disabled={!when.quietHours}
            onChange={(event) => set({ quietTo: minuteOf(event.target.value) })}
          />
        </div>
      </div>
    </section>
  );
}

/** Copy diagnostics (#813): what this computer can run and the latest jobs' records, for a bug report. */
function ContributeTroubleshooting() {
  const [copied, setCopied] = useState(false);
  return (
    <section className={`${card} mb-6 p-5`} aria-label="Troubleshooting">
      <h3 className="mt-0 mb-2 text-base font-bold">Troubleshooting</h3>
      <p className="mt-0 mb-3 text-sm text-muted">
        Copies what this computer can run, what Contribute is doing and the latest 50 jobs' records,
        for a bug report. No text, audio or sign-in details.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={secondary}
          onClick={async () => setCopied(await desktop.contribute.copyDiagnostics())}
        >
          Copy diagnostics
        </button>
        {copied && (
          <span role="status" className="text-sm text-muted">
            Copied.
          </span>
        )}
      </div>
    </section>
  );
}

function VoiceModels({ state }: { state: DesktopContribute }) {
  if (!state.models) return null;
  return (
    <section className={`${card} mb-6 p-5`} aria-label="Voice models">
      <h3 className="mt-0 mb-2 text-base font-bold">Voice models</h3>
      <p className="mt-0 mb-3 text-sm text-muted">
        Each runs on this computer with {state.engine}. An app picks the model its narration needs;
        this computer only takes jobs for the models you download.
      </p>
      <ul className="m-0 flex list-none flex-col gap-5 p-0">
        {state.models.map((model) => (
          <li key={model.id}>
            <VoiceModel model={model} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function VoiceModel({ model }: { model: NonNullable<DesktopContribute['models']>[number] }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const size = megabytes(model.bytes);
  return (
    <div>
      <h4 className="mt-0 mb-1 text-sm font-bold">{model.name}</h4>
      <p className="mt-0 mb-3 text-sm">
        speaks {model.languages} · {size}
      </p>
      {model.ready ? (
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="success">Downloaded</Badge>
          <button type="button" className={secondary} onClick={() => setConfirmDelete(true)}>
            Delete model
          </button>
        </div>
      ) : model.loading !== null ? (
        <ProgressBar
          value={Math.round(model.loading * 100)}
          max={100}
          label={`${model.stage === 'download' ? 'Downloading' : 'Unpacking'} ${model.name}: ${Math.round(model.loading * 100)}%`}
        />
      ) : (
        <>
          <p className="mt-0 mb-3 text-sm text-muted">
            Generating downloads the model ({size}, the one the phone apps use) from sherpa-onnx's
            GitHub release once, checks it and keeps it on this computer until you delete it.
          </p>
          <button
            type="button"
            className={primary}
            onClick={() => desktop.contribute.downloadModel(model.id)}
          >
            Download {model.name} ({size})
          </button>
        </>
      )}
      <ConfirmDialog
        open={confirmDelete}
        variant="danger"
        title={`Delete ${model.name}?`}
        message="Stops generating and frees the model's storage. You can download it again later."
        confirmLabel="Delete"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void desktop.contribute.deleteModel(model.id);
        }}
      />
    </div>
  );
}

function GenerationBacklog({ state }: { state: DesktopContribute }) {
  const [result, setResult] = useState<{ key: string; backlog?: Backlog; error?: string } | null>(
    null,
  );
  const [refresh, setRefresh] = useState(0);
  const [appId, setAppId] = useState('');
  const [query, setQuery] = useState('');
  const [size, setSize] = useState<BacklogFilters['size']>('all');
  const [sort, setSort] = useState<BacklogFilters['sort']>('oldest');
  const selected = [...new Set(state.optedIn)].sort();
  const activeApp = selected.includes(appId) ? appId : '';
  useEffect(() => {
    if (appId && !state.optedIn.includes(appId)) setAppId('');
  }, [appId, state.optedIn]);
  const requestKey = JSON.stringify({
    selected,
    appId: activeApp,
    query,
    size,
    sort,
    refresh,
    history: state.historyVersion,
    current: state.current?.jobId,
  });
  useEffect(() => {
    let active = true;
    const request = JSON.parse(requestKey) as BacklogFilters & { selected: string[] };
    // Debounce typing and discard stale results when selection or filters change.
    const timer = setTimeout(() => {
      const read = request.selected.length
        ? desktop.contribute.backlog({
            appId: request.appId,
            query: request.query,
            size: request.size,
            sort: request.sort,
          })
        : Promise.resolve({ jobs: [], hasMore: false });
      void read.then(
        (backlog) => {
          if (active) setResult({ key: requestKey, backlog });
        },
        () => {
          if (active)
            setResult({ key: requestKey, error: "Couldn't load awaiting jobs. Try Refresh." });
        },
      );
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [requestKey]);
  const current = result?.key === requestKey ? result : null;
  const loading = selected.length > 0 && !current;
  const filtered = Boolean(activeApp || query.trim() || size !== 'all' || sort !== 'oldest');
  const selectStyle =
    'min-w-0 max-w-full rounded-control border border-line bg-panel px-3 py-2 text-sm text-ink';
  return (
    <section className={`${card} p-5`} aria-label="Up next">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="m-0 text-base font-bold">Up next · awaiting generation</h3>
        <button
          type="button"
          className={secondary}
          disabled={loading || !selected.length}
          onClick={() => setRefresh((value) => value + 1)}
        >
          Refresh backlog
        </button>
      </div>
      <p className="text-sm text-muted">
        Jobs from apps selected above. Filters search the full available queue before showing up to
        100 matches. Sorting changes this preview, not which job runs next; other devices may take
        jobs.
      </p>
      {!selected.length ? (
        <p>Select at least one app above to see its upcoming jobs.</p>
      ) : (
        <>
          <div className="mb-4 grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))]">
            <label className="flex flex-col gap-1 text-sm">
              App
              <select
                aria-label="Queue app"
                className={selectStyle}
                value={activeApp}
                onChange={(e) => setAppId(e.target.value)}
              >
                <option value="">All selected apps</option>
                {selected.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Search jobs
              <input
                className={selectStyle}
                type="search"
                value={query}
                maxLength={120}
                placeholder="Title or text"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Job length
              <select
                className={selectStyle}
                value={size}
                onChange={(e) => setSize(e.target.value as BacklogFilters['size'])}
              >
                <option value="all">Any length</option>
                <option value="short">Under 1,000 characters</option>
                <option value="medium">1,000–4,999 characters</option>
                <option value="long">5,000+ characters</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Preview order
              <select
                className={selectStyle}
                value={sort}
                onChange={(e) => setSort(e.target.value as BacklogFilters['sort'])}
              >
                <option value="oldest">Oldest first</option>
                <option value="newest">Newest first</option>
                <option value="shortest">Shortest first</option>
                <option value="longest">Longest first</option>
              </select>
            </label>
          </div>
          {filtered && (
            <button
              type="button"
              className={secondary}
              onClick={() => {
                setAppId('');
                setQuery('');
                setSize('all');
                setSort('oldest');
              }}
            >
              Reset queue filters
            </button>
          )}
          {loading && <p role="status">Loading awaiting jobs…</p>}
          {current?.error && <p role="alert">{current.error}</p>}
          {current?.backlog && (
            <>
              <p className="text-sm text-muted">
                {current.backlog.jobs.length
                  ? `Showing ${current.backlog.jobs.length}${current.backlog.hasMore ? ' of more than 100' : ''} matching jobs.`
                  : filtered
                    ? 'No jobs match these filters. Try resetting them.'
                    : 'No jobs are awaiting generation for your selected apps.'}
              </p>
              <ol className="m-0 list-none p-0 divide-y divide-line">
                {current.backlog.jobs.map((job, index) => (
                  <li key={job.id} className="py-3 min-w-0">
                    <div className="font-semibold break-words">
                      {index + 1}. {job.appId} · {job.key}
                    </div>
                    <div className="text-sm text-muted">
                      {job.model} {job.modelVersion} · {job.inputChars.toLocaleString()} characters
                    </div>
                    <p className="my-1 text-sm break-words">{job.inputPreview}</p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </section>
  );
}

function ContributeApps({ state }: { state: DesktopContribute }) {
  return (
    <section className={`${card} mb-6 p-5`} aria-label="Generation apps">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-4">
        <h3 className="m-0 text-base font-bold">Generation apps</h3>
        <button
          type="button"
          className={secondary}
          disabled={state.appsLoading}
          onClick={() => desktop.contribute.refresh()}
        >
          {state.appsLoading ? 'Looking…' : 'Look again'}
        </button>
      </div>
      {state.appsError && (
        <p role="alert" className="text-sm text-danger">
          {state.appsError} Choose Look again to retry.
        </p>
      )}
      {!state.apps ? (
        <p className="m-0 text-sm text-muted">
          {state.appsLoading
            ? 'Loading…'
            : state.appsError
              ? 'The app list could not be refreshed.'
              : 'Choose Look again to load available apps.'}
        </p>
      ) : state.apps.length === 0 ? (
        <p className="m-0 text-sm text-muted">No app has open work for you right now.</p>
      ) : (
        <ul className="m-0 p-0 list-none divide-y divide-line">
          {state.apps.map((app) => (
            <li key={app.appId} className="flex flex-wrap items-center gap-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="font-bold text-ink-strong">{app.appId}</div>
                {app.oneliner && <div className="text-sm text-muted">{app.oneliner}</div>}
                <div className="text-xs text-muted">
                  {app.problem
                    ? `This computer can't run its jobs (${app.problem})`
                    : `${app.open.toLocaleString()} available job${app.open === 1 ? '' : 's'}`}
                </div>
                {app.availability && <p className="m-0 text-sm text-muted">{app.availability}</p>}
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  aria-label={`Generate for ${app.appId}`}
                  disabled={app.problem !== null}
                  checked={state.optedIn.includes(app.appId)}
                  onChange={(event) => desktop.contribute.setOptIn(app.appId, event.target.checked)}
                />
                Generate for this app
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Segment = [number, number, number, number];
const ms = (n: number) =>
  n >= 10_000
    ? `${(n / 1000).toFixed(0)} s`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)} s`
      : `${Math.round(n)} ms`;
const OUTCOME: Record<HistoryItem['outcome'], string> = {
  in_progress: 'In progress',
  submitted: 'Uploaded',
  skipped: 'Skipped',
  stopped: 'Stopped',
  failed: 'Failed',
};
const VERDICT_TONE = {
  accepted: 'success',
  pending: 'default',
  rejected: 'danger',
  superseded: 'warning',
} as const;

/** An attempt's numbers (#827) as label/value rows: only those it has. */
function attemptRows(item: HistoryItem): [string, string][] {
  const r = item.record;
  const stages = (
    [
      ['load', r.loadMs],
      ['synthesis', r.synthMs],
      ['encode', r.encodeMs],
      ['upload', r.uploadMs],
    ] as const
  )
    .filter(([, n]) => n !== undefined)
    .map(([name, n]) => `${name} ${ms(n!)}`);
  const span = (a?: string, b?: string) => (a === b || !b ? a : `${a ?? '?'} → ${b}`);
  const plug = (c?: boolean) => (c === undefined ? undefined : c ? 'plugged in' : 'on battery');
  const v = item.verdict;
  const rows: [string, string | undefined][] = [
    ['Verdict', v ? `${v.status}${v.reason ? `: ${v.reason}` : ''}` : undefined],
    ['Ended', r.error ? `${r.reason}: ${r.error}` : r.reason],
    ['Ran', r.background ? 'in the background' : 'in the foreground'],
    [
      'Computer',
      [r.device, r.os, r.appVersion && `FreeAppStore ${r.appVersion}`].filter(Boolean).join(' · '),
    ],
    ['Wall time', r.wallMs === undefined ? undefined : ms(r.wallMs)],
    ['Stages', stages.join(' · ') || undefined],
    ['CPU time', r.cpuMs === undefined ? undefined : ms(r.cpuMs)],
    ['Speed', r.rtf === undefined ? undefined : `${r.rtf.toFixed(2)}× real time to synthesize`],
    ['Peak memory', r.peakMemMb === undefined ? undefined : `${r.peakMemMb} MB`],
    ['Power', span(plug(r.chargingStart), plug(r.chargingEnd))],
    ['Thermal', span(r.thermalStart, r.thermalEnd)],
    [
      'Audio',
      r.durationMs === undefined
        ? undefined
        : `${(r.durationMs / 1000).toFixed(1)} s · ${Math.round((r.bytes ?? 0) / 1024)} KB`,
    ],
  ];
  return rows.filter((row): row is [string, string] => !!row[1]);
}

type Current = NonNullable<DesktopContribute['current']>;

/** The job in hand's live numbers (#838), as label/value rows; `now` ticks the elapsed time. */
function liveRows(item: HistoryItem, current: Current, engine: string, now: number) {
  const r = item.record;
  const { sentence, sentences } = current;
  return [
    ['Status', current.encoded ? 'Encoded, uploading' : 'Generating'],
    ['Engine', engine],
    [
      'Progress',
      sentences
        ? `Sentence ${sentence} of ${sentences} (${Math.round((sentence / sentences) * 100)}%)`
        : 'Starting',
    ],
    ['Elapsed', ms(Math.max(0, now - current.at))],
    ['CPU so far', current.cpuMs === null ? undefined : ms(current.cpuMs)],
    [
      'Computer',
      [r.device, r.os, r.appVersion && `FreeAppStore ${r.appVersion}`].filter(Boolean).join(' · '),
    ],
    ['Lease expires', new Date(current.leaseExpiresAt).toLocaleTimeString()],
  ].filter((row): row is [string, string] => !!row[1]);
}

/** This computer's attempts (#827): what it generated, how it went, and playback of its audio. */
function ContributeHistory({ state }: { state: DesktopContribute }) {
  const version = state.historyVersion;
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  // By key, so the detail stays open when the history is read again (a report was sent)
  const [open, setOpen] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` says the history changed
  useEffect(() => {
    void desktop.contribute.history().then(setItems);
  }, [version]);
  return (
    <section className={`${card} mt-6 p-5`} aria-label="History">
      <h3 className="mt-0 mb-3 text-base font-bold">History</h3>
      {!items?.length ? (
        <p className="m-0 text-sm text-muted">Nothing generated on this computer yet.</p>
      ) : (
        <ul className="m-0 p-0 list-none divide-y divide-line">
          {items.map((item) => {
            const key = `${item.appId}/${item.jobId}/${item.at}`;
            return (
              <li key={key}>
                <button
                  type="button"
                  onClick={() => setOpen(open === key ? null : key)}
                  aria-expanded={open === key}
                  className="w-full text-left py-2 flex flex-wrap items-center gap-x-3 gap-y-1 cursor-pointer bg-transparent border-0 text-ink"
                >
                  <Badge variant={item.verdict ? VERDICT_TONE[item.verdict.status] : 'default'}>
                    {item.verdict?.status ?? OUTCOME[item.outcome]}
                  </Badge>
                  <span className="font-bold">{item.appId}</span>
                  <span className="font-code text-sm break-all min-w-0">{item.key}</span>
                  {item.verdict?.report && (
                    <span
                      className={`text-xs font-bold ${item.verdict.report.good ? 'text-success' : 'text-danger'}`}
                    >
                      {item.verdict.report.good ? 'Good' : 'Not good'}
                    </span>
                  )}
                  <span className="ml-auto text-xs text-muted">
                    {new Date(item.at).toLocaleString()}
                  </span>
                </button>
                {open === key && (
                  <HistoryDetail
                    item={item}
                    inHand={
                      item.outcome === 'in_progress' &&
                      state.current?.jobId === item.jobId &&
                      state.current.at === item.at
                        ? state.current
                        : null
                    }
                    engine={state.engine}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function HistoryDetail({
  item,
  inHand,
  engine,
}: {
  item: HistoryItem;
  /** The job in hand's live state, while it is this item (#838). */
  inHand: Current | null;
  engine: string;
}) {
  const [audio, setAudio] = useState<{ url: string; segments: Segment[] } | null | undefined>();
  const [time, setTime] = useState(-1);
  const [now, setNow] = useState(Date.now());
  const [saved, setSaved] = useState<string | null>(null);
  const markRef = useRef<HTMLElement>(null);
  const live = inHand !== null;
  const encoded = inHand?.encoded ?? item.outcome !== 'in_progress';
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  useEffect(() => {
    if (!encoded) return; // the job in hand's audio is kept once it is encoded
    let url: string | null = null;
    let closed = false;
    void desktop.contribute.audio(item.appId, item.jobId).then((kept) => {
      if (closed) return;
      if (!kept) return setAudio(null);
      url = URL.createObjectURL(new Blob([kept.audio as BlobPart], { type: 'audio/mp4' }));
      const segments = (kept.meta as { segments?: Segment[] }).segments ?? [];
      setAudio({ url, segments });
    });
    return () => {
      closed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [item.appId, item.jobId, encoded]);
  const current = audio?.segments.find(([, , start, end]) => time >= start && time < end);
  const marked = current && current[1] <= item.text.length ? current : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the sentence being read
  useEffect(() => {
    markRef.current?.scrollIntoView({ block: 'nearest' });
  }, [marked?.[0]]);
  return (
    <div className="pb-4">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {(inHand ? liveRows(item, inHand, engine, now) : attemptRows(item)).map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted">{name}</dt>
            <dd className="m-0 break-words min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
      {audio ? (
        // biome-ignore lint/a11y/useMediaCaption: generated narration of the text shown below
        <audio
          controls
          src={audio.url}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          className="mt-3 w-full"
        />
      ) : (
        audio === null && (
          <p className="mt-3 mb-0 text-xs text-muted">
            Its audio is no longer kept (only the latest 20 are).
          </p>
        )
      )}
      <p className="mt-2 mb-0 text-sm text-muted whitespace-pre-line break-words max-h-48 overflow-y-auto">
        {marked ? (
          <>
            {item.text.slice(0, marked[0])}
            <mark ref={markRef} className="bg-accent-soft text-ink rounded">
              {item.text.slice(marked[0], marked[1])}
            </mark>
            {item.text.slice(marked[1])}
          </>
        ) : (
          item.text
        )}
        {item.text.length < item.chars ? '…' : ''}
      </p>
      {item.verdict?.submissionId && <ReportForm item={item} />}
      {item.outcome !== 'in_progress' && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={secondary}
            onClick={async () =>
              setSaved(await desktop.contribute.saveRecord(item.appId, item.jobId, item.at))
            }
          >
            Save record…
          </button>
          {saved && <span className="text-xs text-muted break-all">Saved to {saved}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * Good / Not good for this computer's upload, with an optional note (#831): people judge the
 * audio, no AI does. The app owner sees it; sending again changes it.
 */
function ReportForm({ item }: { item: HistoryItem }) {
  const report = item.verdict?.report ?? null;
  const [good, setGood] = useState<boolean | null>(report?.good ?? null);
  const [note, setNote] = useState(report?.note ?? '');
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle');
  const send = async () => {
    if (good === null) return;
    setState('sending');
    try {
      await desktop.contribute.report(item.appId, item.jobId, good, note.trim());
      setState('idle');
    } catch {
      setState('error');
    }
  };
  const choice = (value: boolean, label: string, tone: string) => (
    <button
      type="button"
      aria-pressed={good === value}
      onClick={() => setGood(value)}
      className={`rounded-lg border px-3 py-1 text-sm font-bold cursor-pointer ${good === value ? tone : 'border-line bg-transparent text-ink'}`}
    >
      {label}
    </button>
  );
  return (
    <fieldset className="mt-3 border-0 p-0 m-0">
      <legend className="text-sm font-bold mb-2">Was this upload good?</legend>
      <div className="flex flex-wrap gap-2">
        {choice(true, 'Good', 'border-success bg-success-soft text-success')}
        {choice(false, 'Not good', 'border-danger bg-danger-soft text-danger')}
      </div>
      <textarea
        aria-label="Note (optional)"
        value={note}
        maxLength={500}
        rows={2}
        onChange={(e) => setNote(e.currentTarget.value)}
        placeholder="Note (optional), e.g. a skipped sentence"
        className="mt-2 w-full rounded-lg border border-line bg-paper px-2 py-1 text-sm text-ink"
      />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={send}
          disabled={good === null || state === 'sending'}
          className="rounded-lg border-0 bg-ink px-3 py-1 text-sm font-bold text-paper cursor-pointer disabled:opacity-50"
        >
          {state === 'sending' ? 'Sending…' : report ? 'Change' : 'Send'}
        </button>
        <span role="status" className="text-xs text-muted">
          {state === 'error'
            ? "Couldn't send it. Try again."
            : report
              ? `You said ${report.good ? 'Good' : 'Not good'}. The app owner sees it.`
              : 'The app owner sees what you say. Nothing else checks the audio.'}
        </span>
      </div>
    </fieldset>
  );
}

// ── Publish (#800) ──────────────────────────────────────────────

const SITE = 'https://freeappstore.online';
const link = 'text-accent font-semibold hover:underline';
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Create, check, publish and push apps: a GUI over the bundled `fas` CLI and git. */
function Publish({ state }: { state: PublishState }) {
  useEffect(() => {
    void desktop.publish.refresh();
  }, []);
  const busy = state.task?.running === true;
  return (
    <>
      <h1 className="mt-0 mb-2 text-3xl font-extrabold">Publish your apps</h1>
      <p className="mt-0 mb-8 text-muted max-w-2xl">
        Create an app on this computer from the FreeAppStore starter, check it, publish it and push
        your changes. Every push to main deploys it to its own address.
      </p>
      <PublishAccount state={state} busy={busy} />
      {state.task && <TaskOutput task={state.task} />}
      <Projects state={state} busy={busy} />
      {state.account && !state.account.expired && <MyApps apps={state.apps} busy={busy} />}
    </>
  );
}

function PublishAccount({ state, busy }: { state: PublishState; busy: boolean }) {
  const api = desktop.publish;
  const { account, signIn } = state;
  return (
    <section className={`${card} mb-8 p-5`} aria-label="Publishing account">
      {signIn ? (
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <div className="text-sm text-muted">Enter this code on GitHub</div>
            <div data-testid="device-code" className="font-code text-3xl font-bold text-ink-strong">
              {signIn.code}
            </div>
          </div>
          <button
            type="button"
            className={secondary}
            onClick={() => navigator.clipboard.writeText(signIn.code)}
          >
            Copy code
          </button>
          <a href={signIn.url} target="_blank" rel="noreferrer" className={link}>
            Open GitHub
          </a>
          <button type="button" className={secondary} onClick={() => api.cancel()}>
            Cancel
          </button>
        </div>
      ) : account ? (
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex-1 min-w-0">
            <div data-testid="publish-account" className="font-semibold text-ink-strong">
              Signed in as @{account.login}
            </div>
            {account.expired ? (
              <p className="m-0 text-sm text-danger">Your sign-in expired. Sign in again.</p>
            ) : (
              <p className="m-0 text-sm text-muted">
                The same sign-in as the fas command-line tool on this computer.
              </p>
            )}
          </div>
          {account.expired && (
            <button type="button" className={primary} disabled={busy} onClick={() => api.signIn()}>
              Sign in again
            </button>
          )}
          <button type="button" className={secondary} disabled={busy} onClick={() => api.signOut()}>
            Sign out
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4">
          <p className="m-0 flex-1 min-w-0 basis-60 max-w-full text-sm">
            Publishing needs a GitHub account: each app gets its own repository. This is the sign-in
            of the fas command-line tool, so signing in here signs it in too.
          </p>
          <button type="button" className={primary} disabled={busy} onClick={() => api.signIn()}>
            Sign in with GitHub
          </button>
        </div>
      )}
    </section>
  );
}

function TaskOutput({ task }: { task: NonNullable<PublishState['task']> }) {
  const end = useRef<HTMLPreElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new output
  useEffect(() => {
    end.current?.scrollTo({ top: end.current.scrollHeight });
  }, [task.output.length]);
  return (
    <section className={`${card} mb-8 p-5`} aria-label="Output">
      <div className="mb-3 flex items-center gap-3">
        <h2 className="m-0 text-base font-bold">{task.label}</h2>
        <span data-testid="task-status">
          {task.running ? (
            <Badge variant="accent">running</Badge>
          ) : task.ok ? (
            <Badge variant="success">done</Badge>
          ) : (
            <Badge variant="danger">failed</Badge>
          )}
        </span>
        {task.running && (
          <button
            type="button"
            className={`${secondary} ml-auto`}
            onClick={() => desktop.publish.cancel()}
          >
            Stop
          </button>
        )}
      </div>
      <pre
        ref={end}
        data-testid="task-output"
        className="m-0 max-h-64 overflow-y-auto wrap-anywhere rounded-control bg-paper p-3 text-xs font-code whitespace-pre-wrap"
      >
        {task.output.join('\n')}
      </pre>
    </section>
  );
}

function Projects({ state, busy }: { state: PublishState; busy: boolean }) {
  const api = desktop.publish;
  const [creating, setCreating] = useState(false);
  const [appId, setAppId] = useState('');
  return (
    <Section
      title="On this computer"
      aside={
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => setCreating(true)}
          >
            New app
          </button>
          <button type="button" className={secondary} disabled={busy} onClick={() => api.add()}>
            Add folder
          </button>
        </div>
      }
    >
      {creating && (
        <form
          className={`${card} mb-4 p-5 flex flex-wrap items-end gap-3`}
          onSubmit={(event) => {
            event.preventDefault();
            void api.create(appId.trim()).then((ok) => {
              if (ok) {
                setCreating(false);
                setAppId('');
              }
            });
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold">App id</span>
            <input
              name="app-id"
              value={appId}
              onChange={(e) => setAppId(e.target.value.toLowerCase())}
              placeholder="moon-tides"
              className={field}
              required
            />
          </label>
          <span className="text-xs text-muted flex-1 min-w-0 basis-48 max-w-full">
            Its address will be {appId || '<id>'}.freeappstore.online. Next, choose the folder to
            create it in.
          </span>
          <button type="submit" className={primary} disabled={busy || !appId.trim()}>
            Create
          </button>
          <button type="button" className={secondary} onClick={() => setCreating(false)}>
            Cancel
          </button>
        </form>
      )}
      {state.projects.length === 0 ? (
        <div className={card}>
          <EmptyState
            title="No apps on this computer yet"
            message="Create one from the starter, or add a folder you made with fas init."
          />
        </div>
      ) : (
        <ul className="m-0 p-0 list-none grid gap-3">
          {state.projects.map((project) => (
            <ProjectCard
              key={project.path}
              project={project}
              published={state.apps?.find((a) => a.id === project.appId) ?? null}
              signedIn={!!state.account && !state.account.expired}
              busy={busy}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

function ProjectCard({
  project,
  published,
  signedIn,
  busy,
}: {
  project: Project;
  published: MyApp | null;
  signedIn: boolean;
  busy: boolean;
}) {
  const api = desktop.publish;
  const [publishing, setPublishing] = useState(false);
  const [category, setCategory] = useState('');
  const [oneliner, setOneliner] = useState('');
  const [message, setMessage] = useState('');
  const { path, appId, changes, checks } = project;
  const failed = checks?.filter((c) => c.status === 'fail') ?? [];
  const warned = checks?.filter((c) => c.status === 'warn') ?? [];
  return (
    <li className={`${card} p-5`} data-testid={`project-${appId ?? folderName(path)}`}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-bold text-ink-strong">{folderName(path)}</span>
            {published ? <Badge variant="success">published</Badge> : <Badge>not published</Badge>}
          </div>
          <div className="text-xs text-muted font-code truncate">{path}</div>
          <div className="text-sm text-muted">
            {appId ? `${appId}.freeappstore.online` : 'No app id in fas.json'}
            {changes ? ` · ${changes} changed file${changes === 1 ? '' : 's'}` : ''}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={secondary}
            disabled={busy}
            onClick={() => api.check(path)}
          >
            Check
          </button>
          {!published && (
            <button
              type="button"
              className={primary}
              disabled={busy || !signedIn || !appId}
              title={signedIn ? undefined : 'Sign in to publish'}
              onClick={() => setPublishing(true)}
            >
              Publish…
            </button>
          )}
          <button type="button" className={secondary} onClick={() => api.show(path)}>
            Show folder
          </button>
          <button
            type="button"
            className={secondary}
            disabled={busy}
            onClick={() => api.remove(path)}
            title="Removes it from this list; the folder stays"
          >
            Remove
          </button>
        </div>
      </div>
      {checks && (
        <div className="mt-3 text-sm" data-testid="check-summary">
          {failed.length === 0 ? (
            <span className="text-success font-semibold">
              Ready to publish: {checks.length - warned.length} passed
              {warned.length ? `, ${warned.length} warning${warned.length === 1 ? '' : 's'}` : ''}
            </span>
          ) : (
            <span className="text-danger font-semibold">
              {failed.length} check{failed.length === 1 ? '' : 's'} failed
            </span>
          )}
          <ul className="mt-1 mb-0 pl-5">
            {[...failed, ...warned].map((c) => (
              <li key={c.name} className={c.status === 'fail' ? 'text-danger' : 'text-muted'}>
                <span className="font-semibold">{c.name}</span>: {c.detail}
              </li>
            ))}
          </ul>
        </div>
      )}
      {publishing && !published && (
        <form
          className="mt-4 pt-4 border-t border-line grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))]"
          onSubmit={(event) => {
            event.preventDefault();
            void api.publish(path, { category, oneliner }).then((ok) => {
              if (ok) setPublishing(false);
            });
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold">Category</span>
            <select
              name="category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className={`${field} cursor-pointer`}
              required
            >
              <option value="">Choose…</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold">One-line description</span>
            <input
              name="oneliner"
              value={oneliner}
              onChange={(e) => setOneliner(e.target.value)}
              maxLength={200}
              placeholder="What it does, in one line"
              className={field}
              required
            />
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" className={primary} disabled={busy}>
              Publish
            </button>
            <button type="button" className={secondary} onClick={() => setPublishing(false)}>
              Cancel
            </button>
          </div>
          <p className="m-0 text-xs text-muted col-span-full">
            Publishing checks the app, creates its repository in the freeappstore-online
            organisation and its address. It goes live after you push.
          </p>
        </form>
      )}
      {published && (
        <form
          className="mt-4 pt-4 border-t border-line flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void api.push(path, message).then((ok) => {
              if (ok) setMessage('');
            });
          }}
        >
          {changes ? (
            <label className="flex flex-col gap-1 text-sm flex-1 min-w-0 basis-60 max-w-full">
              <span className="font-semibold">What changed</span>
              <input
                name="message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Add a dark mode"
                className={field}
                required
              />
            </label>
          ) : (
            <span className="text-sm text-muted flex-1 min-w-0 basis-60 max-w-full">
              Pushes main to {published.repoUrl.replace(/^https:\/\//, '')}, which deploys it.
            </span>
          )}
          <button type="submit" className={primary} disabled={busy}>
            {changes ? 'Commit and push' : 'Push'}
          </button>
          <a href={published.appUrl} target="_blank" rel="noreferrer" className={link}>
            Open {appId}.freeappstore.online
          </a>
        </form>
      )}
    </li>
  );
}

function MyApps({ apps, busy }: { apps: MyApp[] | null; busy: boolean }) {
  return (
    <Section
      title="Your published apps"
      aside={
        <button
          type="button"
          className={secondary}
          disabled={busy}
          onClick={() => desktop.publish.refresh()}
        >
          Refresh
        </button>
      }
    >
      {!apps ? (
        <p className="text-muted">Loading…</p>
      ) : apps.length === 0 ? (
        <div className={card}>
          <EmptyState title="No published apps yet" message="Publish one from this computer." />
        </div>
      ) : (
        <ul className="m-0 p-0 list-none grid gap-3" data-testid="my-apps">
          {apps.map((app) => (
            <li key={app.id} className={`${card} p-4 flex flex-wrap items-center gap-3`}>
              <div className="flex-1 min-w-0">
                <div className="font-bold text-ink-strong">{app.id}</div>
                {app.oneliner && <div className="text-sm text-muted truncate">{app.oneliner}</div>}
              </div>
              <button type="button" className={secondary} onClick={() => desktop.openApp(app.id)}>
                Open
              </button>
              <a
                href={`${SITE}/app/build/app/${app.id}`}
                target="_blank"
                rel="noreferrer"
                className={link}
              >
                Edit with VibeCode
              </a>
              <a
                href={`${SITE}/app/apps/${app.id}`}
                target="_blank"
                rel="noreferrer"
                className={link}
              >
                Console
              </a>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Activity({ state }: { state: DesktopState }) {
  const [clear, setClear] = useState(false);
  return (
    <Section
      title="AI activity"
      aside={
        <button
          type="button"
          className={secondary}
          disabled={!state.log.length && !state.activityError}
          onClick={() => setClear(true)}
        >
          Clear history
        </button>
      }
    >
      <p className="text-sm text-muted">
        The latest 1,000 calls stay on this computer across restarts and updates. Saved activity
        contains the time, app, tool and outcome. Arguments, results and error details are not
        saved.
      </p>
      {state.activityError && (
        <p role="alert" className="text-sm text-danger">
          {state.activityError}
        </p>
      )}
      <ConfirmDialog
        open={clear}
        title="Clear AI activity?"
        message="Deletes the saved activity on this computer. Your app data is unchanged."
        confirmLabel="Clear history"
        variant="danger"
        onCancel={() => setClear(false)}
        onConfirm={() => {
          setClear(false);
          void desktop.clearActivity();
        }}
      />
      {state.log.length === 0 ? (
        <div className={card}>
          <EmptyState
            title="No AI calls yet"
            message="Each call an AI client makes through FreeAppStore shows up here."
          />
        </div>
      ) : (
        <ol className="m-0 p-0 list-none grid gap-3" aria-label="AI calls">
          {state.log.map((entry) => (
            <li key={entry.id} className={`${card} p-4`}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-sm">
                <time className="text-muted" dateTime={new Date(entry.at).toISOString()}>
                  {new Date(entry.at).toLocaleTimeString()}
                </time>
                <Badge variant={entry.ok ? 'success' : 'danger'}>{entry.ok ? 'ok' : 'error'}</Badge>
              </div>
              <dl className="m-0 text-sm">
                <Row
                  label="Tool"
                  value={
                    <span className="font-code">
                      {entry.tool}
                      {entry.appTool && ` → ${entry.appTool}`}
                    </span>
                  }
                />
                <Row label="App" value={<span className="font-code">{entry.appId ?? '—'}</span>} />
              </dl>
              {!entry.ok && entry.error && <p className="mb-0 text-sm text-muted">{entry.error}</p>}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/** Connect this computer with the phone apps' device pairing (#826); also the Account page's sign-in. */
function ConnectCard({ state }: { state: DesktopContribute }) {
  const api = desktop.contribute;
  return (
    <div className={`${card} p-5`}>
      <p className="mt-0 mb-4 text-sm">
        Connect this computer to your FreeAppStore account. Your browser opens the device connection
        page the phone apps use: sign in there and approve.
      </p>
      {state.pairError && (
        <p
          role="alert"
          className="mt-0 mb-4 rounded-control bg-danger-soft text-danger p-3 text-sm"
        >
          {state.pairError}
        </p>
      )}
      {state.pairing ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted">Waiting for you to approve in your browser…</span>
          <button type="button" className={secondary} onClick={() => api.cancel()}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className={primary} onClick={() => api.connect()}>
          Connect this computer
        </button>
      )}
    </div>
  );
}

type DesktopProfile = NonNullable<DesktopState['profile']>;

/** The account's picture (a data: URL from the main process), its initial until it loads. */
function Avatar({ profile, size }: { profile: DesktopProfile; size: string }) {
  return profile.avatar ? (
    <img src={profile.avatar} alt="" className={`${size} shrink-0 rounded-full object-cover`} />
  ) : (
    <span
      aria-hidden="true"
      className={`${size} shrink-0 inline-flex items-center justify-center rounded-full bg-accent-soft text-accent font-bold`}
    >
      {profile.user.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

const PROVIDERS: Record<string, string> = {
  github: 'GitHub',
  google: 'Google',
  apple: 'Apple',
  email: 'Email',
};
const CONSOLE_URL = 'https://freeappstore.online/app/';
const DELETE_ACCOUNT_URL = 'https://freeappstore.online/app/settings?delete-account=1';
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'long' });

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
      <dt className="text-sm font-semibold text-ink">{label}</dt>
      <dd className="m-0 text-sm text-muted break-all">{value}</dd>
    </div>
  );
}

/** The signed-in account in full, and this computer's connection (#829). */
function Account({ state }: { state: DesktopState }) {
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const { profile } = state;
  if (!state.contribute.connected)
    return (
      <Section title="Account">
        <ConnectCard state={state.contribute} />
      </Section>
    );
  if (!profile)
    return (
      <Section title="Account">
        <p className="text-muted">Loading your account…</p>
      </Section>
    );
  const { user, device } = profile;
  const provider = PROVIDERS[user.provider] ?? user.provider;
  const link = 'text-accent font-semibold hover:underline';
  return (
    <Section
      title="Account"
      aside={
        <button type="button" className={secondary} onClick={() => setConfirmSignOut(true)}>
          Sign out
        </button>
      }
    >
      <div className="mb-6 flex items-center gap-4">
        <Avatar profile={profile} size="h-16 w-16" />
        <div className="min-w-0">
          <div data-testid="profile-name" className="text-2xl font-extrabold text-ink-strong">
            {user.name}
          </div>
          <div className="text-muted">{user.login ? `@${user.login}` : provider}</div>
        </div>
      </div>
      <div className="grid gap-6 grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))]">
        <section className={`${card} p-5`} aria-label="Profile">
          <dl className="m-0 divide-y divide-line">
            <Row label="Signed in with" value={provider} />
            <Row label="User ID" value={<span className="font-code">{user.id}</span>} />
            {user.email && <Row label="Email" value={user.email} />}
            <Row label="Roles" value={user.roles.join(', ')} />
            {user.roles.includes('creator') && (
              <Row
                label="Your apps"
                value={
                  <>
                    {user.appCount}{' '}
                    <a href={CONSOLE_URL} target="_blank" rel="noreferrer" className={link}>
                      Open the console
                    </a>
                  </>
                }
              />
            )}
          </dl>
        </section>
        <section className={`${card} p-5`} aria-label="This computer">
          <dl className="m-0 divide-y divide-line">
            <Row label="This computer" value={device.label} />
            <Row label="Version" value={state.version} />
            <Row label="Connected" value={day(device.createdAt)} />
            <Row label="Connection expires" value={day(device.expiresAt)} />
          </dl>
        </section>
      </div>
      <AddPhone />
      <div className="mt-6 flex flex-wrap gap-6 text-sm">
        <a href={CONSOLE_URL} target="_blank" rel="noreferrer" className={link}>
          Manage account
        </a>
        <a
          href={DELETE_ACCOUNT_URL}
          target="_blank"
          rel="noreferrer"
          className="text-danger font-semibold hover:underline"
        >
          Delete account
        </a>
      </div>
      <ConfirmDialog
        open={confirmSignOut}
        title="Sign out of this computer?"
        message="Stops contributing and removes this computer's connection to your account. You can connect it again any time."
        confirmLabel="Sign out"
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={() => {
          setConfirmSignOut(false);
          void desktop.contribute.disconnect();
        }}
      />
    </Section>
  );
}

/** `text` as a QR code, dark on white whatever the theme, so every camera reads it. */
function QrCode({ text }: { text: string }) {
  const { size, data } = encode(text, { border: 2 });
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Pairing QR code"
      className="h-auto w-48 max-w-full shrink-0 rounded-control"
    >
      <rect width={size} height={size} className="fill-white" />
      <path d={path} className="fill-black" />
    </svg>
  );
}

/**
 * Add a phone (#845): a 5-minute, single-use code from the server, as a QR for the phone app to
 * scan and as text to type (docs/native-companion.md). The console lists the devices.
 */
function AddPhone() {
  const [pair, setPair] = useState<PairCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!pair) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pair]);
  const create = async () => {
    setError(null);
    try {
      setPair(await desktop.pairCode());
      setNow(Date.now());
    } catch (err) {
      setError(
        (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      );
    }
  };
  const left = pair ? Math.max(0, Math.ceil((pair.expiresAt - now) / 1000)) : 0;
  return (
    <section className={`${card} mt-6 p-5`} aria-label="Add a phone">
      <h3 className="mt-0 mb-2 text-base font-bold">Add a phone</h3>
      {!pair ? (
        <>
          <p className="mt-0 mb-4 text-sm text-muted">
            Connect the FreeAppStore phone app to this account by scanning a code, without signing
            in on the phone.
          </p>
          <button type="button" className={secondary} onClick={create}>
            Show a code
          </button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-5">
          {left > 0 && <QrCode text={pair.url} />}
          <div className="min-w-0">
            <p className="mt-0 mb-2 text-sm">Scan with the FreeAppStore app, or type this code:</p>
            <p data-testid="pair-code" className="mt-0 mb-2 font-code text-lg select-all">
              {pair.code}
            </p>
            <p className="mt-0 mb-4 text-xs text-muted">
              {left > 0
                ? `Works once, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} more. See your devices in the console.`
                : 'This code expired.'}
            </p>
            <div className="flex flex-wrap gap-3">
              {left === 0 && (
                <button type="button" className={secondary} onClick={create}>
                  New code
                </button>
              )}
              <button type="button" className={secondary} onClick={() => setPair(null)}>
                {left > 0 ? 'Cancel' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="mt-4 mb-0 rounded-control bg-danger-soft text-danger p-3 text-sm"
        >
          {error}
        </p>
      )}
    </section>
  );
}

/** This build's version, build number and commit, its release notes (#832), and updates (#839). */
function About({ state, openWhatsNew }: { state: DesktopState; openWhatsNew: () => void }) {
  const { updates } = state;
  const checked = updates.checkedAt
    ? `Last checked ${new Date(updates.checkedAt).toLocaleString()}.`
    : '';
  return (
    <Section title="About">
      <section className={`${card} p-5`} aria-label="About">
        <dl className="m-0 divide-y divide-line">
          <Row label="Version" value={<span data-testid="app-version">{state.version}</span>} />
        </dl>
        {updates.supported ? (
          <div className="mt-4 pt-4 border-t border-line">
            <label className="flex items-center gap-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                checked={updates.auto}
                onChange={(event) => desktop.setAutoUpdate(event.target.checked)}
              />
              <span>
                <span className="font-semibold text-ink">Check for updates automatically</span>
                <span className="text-muted"> — when FreeAppStore starts and once a day</span>
              </span>
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={secondary}
                disabled={updates.status === 'checking' || updates.status === 'downloading'}
                onClick={() => desktop.update('check')}
              >
                {updates.status === 'checking' ? 'Checking…' : 'Check now'}
              </button>
              <span className="text-xs text-muted">
                {updates.status === 'error'
                  ? `Couldn't check for updates (${updates.error}).`
                  : updates.version
                    ? `Version ${updates.version} is available.`
                    : `${checked} This is the newest version.`.trim()}
              </span>
            </div>
          </div>
        ) : (
          <p className="mt-4 mb-0 text-xs text-muted">
            {updates.storeManaged
              ? 'Updates are managed by Microsoft Store. Open its Library to check for updates.'
              : 'Development build: installed builds check for updates.'}
          </p>
        )}
      </section>
      <div className="mt-4 text-sm">
        <button
          type="button"
          onClick={openWhatsNew}
          className="bg-transparent border-0 p-0 text-accent font-semibold hover:underline cursor-pointer"
        >
          What's new
        </button>
      </div>
    </Section>
  );
}

/** A newer version (#839): Restart to update when downloaded, or (macOS) download it. */
function UpdateBanner({ state, openWhatsNew }: { state: DesktopState; openWhatsNew: () => void }) {
  const { status, version, percent } = state.updates;
  if (!version || (status !== 'ready' && status !== 'manual' && status !== 'downloading'))
    return null;
  return (
    <section
      aria-label="Update"
      className={`${card} mb-6 p-4 flex flex-wrap items-center gap-3 border-accent`}
    >
      <div className="min-w-0 flex-1 basis-64 text-sm">
        <span className="font-bold text-ink-strong">
          {status === 'ready'
            ? `FreeAppStore ${version} is ready to install.`
            : `FreeAppStore ${version} is available.`}
        </span>{' '}
        <span className="text-muted">
          {status === 'downloading'
            ? `Downloading… ${percent ?? 0}%`
            : status === 'manual'
              ? 'Download it and replace the app in Applications.'
              : 'Restarting takes a few seconds.'}
        </span>
      </div>
      <button type="button" className={secondary} onClick={openWhatsNew}>
        What's new
      </button>
      {status !== 'downloading' && (
        <button type="button" className={primary} onClick={() => desktop.update('apply')}>
          {status === 'ready' ? 'Restart to update' : 'Download'}
        </button>
      )}
    </section>
  );
}

type ReleaseNotes = Awaited<ReturnType<typeof desktop.releaseNotes>>;

/** Release notes (the GitHub release body) of the newer version, if any, and of this one (#839). */
function WhatsNew({ state }: { state: DesktopState }) {
  const current = state.version.split(' ')[0]!;
  const versions = [state.updates.version, current].filter(
    (v, i, all): v is string => !!v && all.indexOf(v) === i,
  );
  return (
    <Section title="What's new">
      {versions.map((version) => (
        <ReleaseNotesCard key={version} version={version} current={version === current} />
      ))}
      <a
        href="https://github.com/freeappstore-online/platform/releases?q=desktop-v&expanded=true"
        target="_blank"
        rel="noreferrer"
        className="text-sm text-accent font-semibold hover:underline"
      >
        All desktop releases
      </a>
    </Section>
  );
}

function ReleaseNotesCard({ version, current }: { version: string; current: boolean }) {
  const [notes, setNotes] = useState<ReleaseNotes | undefined>();
  const [error, setError] = useState(false);
  useEffect(() => {
    desktop
      .releaseNotes(version)
      .then(setNotes)
      .catch(() => setError(true));
  }, [version]);
  const lines = (notes?.body ?? '').split(/\r?\n/).filter((line) => line.trim());
  return (
    <section className={`${card} mb-6 p-5`} aria-label={`Version ${version}`}>
      <div className="mb-3 flex flex-wrap items-baseline gap-3">
        <h3 className="m-0 text-base font-bold">Version {version}</h3>
        <Badge variant={current ? 'default' : 'accent'}>{current ? 'This version' : 'New'}</Badge>
        {notes?.published && (
          <span className="text-xs text-muted">
            {new Date(notes.published).toLocaleDateString(undefined, { dateStyle: 'long' })}
          </span>
        )}
      </div>
      {error ? (
        <p className="m-0 text-sm text-muted">
          Couldn't load the release notes. Check your connection.
        </p>
      ) : notes === undefined ? (
        <p className="m-0 text-sm text-muted">Loading…</p>
      ) : notes === null ? (
        <p className="m-0 text-sm text-muted">This version has no release notes.</p>
      ) : (
        <div data-testid="release-notes" className="text-sm">
          {lines
            .filter((line) => !line.startsWith('- '))
            .map((line) => (
              <p key={line} className="mt-0 mb-2">
                {line}
              </p>
            ))}
          <ul className="m-0 pl-5 list-disc">
            {lines
              .filter((line) => line.startsWith('- '))
              .map((line) => (
                <li key={line}>{line.slice(2)}</li>
              ))}
          </ul>
        </div>
      )}
    </section>
  );
}
