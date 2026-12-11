import { useState, useEffect, useCallback, lazy, Suspense } from 'react'
import { initApp } from '@freeappstore/sdk'
import type { User } from '@freeappstore/sdk'
import { useAuth } from '@freeappstore/sdk/hooks'
import { Avatar, SignInButton, ThemeToggle, TextSizeToggle, ProfileMenu, ProfilePage, FasShell } from '@freeappstore/sdk/ui'
import { AppDetail } from './AppDetail'
import {
  type DeployStatus,
  TONE_BG,
  deriveBadge,
  fetchOwnedDeployStatuses,
  formatTimeAgo,
} from './deploy-status'
import { API_URL, authHeaders } from './builder/lib/api'
import { PublishForm } from './PublishForm'
import { GeneratePage } from './GeneratePage'
import { AudioLibrary } from './AudioLibrary'
import { TranslationLibrary } from './TranslationLibrary'
import { Landing } from './Landing'
import { LibraryTabs } from './LibraryTabs'
import { OnlineApps } from './OnlineApps'
import { BASE, SiteNav, go } from './SiteNav'

// Lazy — the builder is a large react-router island; keep it out of the console's
// initial bundle and load it only when the user opens /build.
const BuilderApp = lazy(() => import('./builder/BuilderApp'))

const fas = initApp({ appId: 'console' })
// Stable identity: panels key their load effects on getToken, so an inline
// arrow would refetch every panel on each App render (#772).
const getToken = () => fas.auth.token

type View = 'dashboard' | 'app-detail' | 'publish' | 'generate' | 'ui-library' | 'builder' | 'audio-library' | 'translations' | 'online-apps'

interface AppEntry {
  id: string
  name: string
  createdAt: string
  category?: string | null
  description?: string | null
}

class LoadError extends Error {
  status: number
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.status = status
  }
}

async function fetchApps(token: string | null): Promise<AppEntry[]> {
  if (!token) return []
  const res = await fetch(`${API_URL}/v1/apps/mine`, { headers: authHeaders(token) })
  // Thrown, not turned into an empty list: "no apps" must mean no apps (#591).
  if (!res.ok) throw new LoadError(res.status)
  const data = (await res.json()) as { apps: { id: string; ownerLogin: string; createdAt: number; category?: string | null; oneliner?: string | null; store?: string | null }[] }
  return (data.apps ?? []).map((a) => ({
    id: a.id,
    name: a.id,
    createdAt: new Date(a.createdAt).toISOString(),
    category: a.category,
    description: a.oneliner,
  })).sort((a, b) => a.id.localeCompare(b.id))
}

interface Draft {
  id: string
  name: string
}

/** VibeCode sessions that were never deployed, so Apps lists everything the user owns (#588). */
async function fetchDrafts(token: string | null): Promise<Draft[]> {
  if (!token) return []
  const res = await fetch(`${API_URL}/v1/agent/sessions?limit=100`, { headers: authHeaders(token) })
  if (!res.ok) return []
  const data = (await res.json()) as { sessions: { id: string; name: string; deployed: boolean; updatedAt: number }[] }
  return data.sessions
    .filter((s) => !s.deployed)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, name }) => ({ id, name }))
}

function parseRoute(): { view: View; appId: string | null } {
  let path = location.pathname.slice(BASE.length) || '/'
  // Settings is one page, in the builder (#587). The SDK still deep-links apps
  // to /settings?delete-account=1, so keep the query.
  if (path === '/settings') {
    path = '/build/profile'
    history.replaceState(null, '', BASE + path + location.search)
  }
  // The builder is a self-contained react-router island; anything under /build
  // is its territory (it manages its own sub-routes).
  if (path === '/build' || path.startsWith('/build/')) return { view: 'builder', appId: null }
  const appMatch = path.match(/^\/apps\/([a-z0-9-]+)(?:\/(.+))?$/)
  if (appMatch) return { view: 'app-detail', appId: appMatch[1] }
  if (path === '/publish') return { view: 'publish', appId: null }
  if (path === '/online-apps') return { view: 'online-apps', appId: null }
  if (path === '/translations') return { view: 'translations', appId: null }
  if (path === '/library' || path === '/audio-library') return { view: 'audio-library', appId: null }
  if (path === '/generate') return { view: 'generate', appId: null }
  if (path === '/ui-library') return { view: 'ui-library', appId: null }
  return { view: 'dashboard', appId: null }
}

// Global setter — assigned by App component on mount.
let _setRoute: ((r: { view: View; appId: string | null }) => void) | null = null

function navigate(view: View, appId?: string) {
  let path = '/'
  if (view === 'app-detail' && appId) path = `/apps/${appId}`
  else if (view === 'publish') path = '/publish'
  else if (view === 'generate') path = '/generate'
  else if (view === 'ui-library') path = '/ui-library'
  else if (view === 'builder') path = '/build'
  history.pushState(null, '', BASE + path)
  const next = parseRoute()
  if (_setRoute) _setRoute(next)
}

/** Open an existing app in the VibeCode builder, which imports its repo (#12). */
function openInVibeCode(appId: string) {
  history.pushState(null, '', `${BASE}/build?app=${encodeURIComponent(appId)}`)
  if (_setRoute) _setRoute(parseRoute())
}

export default function App() {
  const { user, loading } = useAuth(fas)
  const [route, setRoute] = useState(parseRoute)
  const [apps, setApps] = useState<AppEntry[]>([])
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [appsError, setAppsError] = useState(false)
  // undefined until the first fetch resolves, so badges render nothing rather
  // than flashing "unavailable" on load.
  const [deployStatuses, setDeployStatuses] = useState<Record<string, DeployStatus> | undefined>(undefined)

  // Register global setter + listen for browser back/forward
  useEffect(() => {
    _setRoute = setRoute
    const handler = () => setRoute(parseRoute())
    window.addEventListener('popstate', handler)
    return () => {
      _setRoute = null
      window.removeEventListener('popstate', handler)
    }
  }, [])

  const view = route.view
  const selectedAppId = route.appId

  const setView = useCallback((v: View) => navigate(v), [])

  const reloadApps = useCallback(async () => {
    try {
      setApps(await fetchApps(fas.auth.token))
      setAppsError(false)
    } catch (err) {
      // The session was revoked or expired: back to the sign-in page.
      if (err instanceof LoadError && err.status === 401) { fas.auth.signOut(); return }
      setAppsError(true)
    }
    try { setDrafts(await fetchDrafts(fas.auth.token)) } catch {}
    // One authenticated request covering every app the user owns, instead of
    // one unauthenticated GitHub call per badge (#32).
    try { setDeployStatuses(await fetchOwnedDeployStatuses(fas.auth.token)) } catch { setDeployStatuses({}) }
  }, [])

  // On every visit to Apps, not once per sign-in: publishing or deploying a
  // draft elsewhere in the console changes the list.
  useEffect(() => {
    if (user && view === 'dashboard') reloadApps()
  }, [user, view, reloadApps])

  const openAppDetail = useCallback((id: string) => {
    navigate('app-detail', id)
  }, [])

  if (view === 'audio-library' || view === 'translations') return (
    <div className="min-h-[100dvh] flex flex-col">
      <SiteNav user={user} onSignIn={() => fas.auth.signIn()} onSignOut={() => fas.auth.signOut()} />
      <main className="flex-1 mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8"><LibraryTabs active={view === 'translations' ? 'translations' : 'audio'} />{view === 'translations' ? <TranslationLibrary /> : <AudioLibrary />}</main>
    </div>
  )

  if (loading) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center">
        <p className="text-muted">Loading...</p>
      </div>
    )
  }

  if (!user) return <Landing onSignIn={(provider) => fas.auth.signIn(provider)} />

  // The builder is immersive (chat + live preview, its own toolbar) — render it
  // full-bleed without the console Header shell. Scoped `.builder-root` restores
  // the builder's original (opaque) design tokens.
  if (view === 'builder') {
    return (
      <div className="builder-root">
        <Suspense fallback={<div className="flex min-h-[100dvh] items-center justify-center"><p className="text-muted">Loading builder…</p></div>}>
          <BuilderApp basename={`${BASE}/build`} />
        </Suspense>
      </div>
    )
  }

  return (
    <div className="min-h-[100dvh] flex flex-col">
      <SiteNav user={user} onSignIn={() => fas.auth.signIn()} onSignOut={() => fas.auth.signOut()} />
      <main className="flex-1 mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8">
        {view === 'dashboard' && (
          <Dashboard user={user} apps={apps} drafts={drafts} error={appsError} onRetry={reloadApps} deployStatuses={deployStatuses} onOpenApp={openAppDetail} onPublish={() => setView('publish')} />
        )}
        {view === 'app-detail' && selectedAppId && (
          <AppDetail
            appId={selectedAppId}
            appName={apps.find((a) => a.id === selectedAppId)?.name ?? selectedAppId}
            getToken={getToken}
            onBack={() => navigate('dashboard')}
            onOpenInVibeCode={() => openInVibeCode(selectedAppId)}
          />
        )}
        {view === 'publish' && <PublishView getToken={getToken} />}
        {view === 'online-apps' && <OnlineApps accountId={user.id} getToken={getToken} />}
        {view === 'generate' && <GeneratePage fas={fas} />}
        {view === 'ui-library' && <UILibraryView />}
      </main>
    </div>
  )
}

function Dashboard({ user, apps, drafts, error, onRetry, deployStatuses, onOpenApp, onPublish }: { user: User; apps: AppEntry[]; drafts: Draft[]; error: boolean; onRetry: () => void; deployStatuses: Record<string, DeployStatus> | undefined; onOpenApp: (id: string) => void; onPublish: () => void }) {
  return (
    <div className="space-y-8">
      <div className="rounded-2xl border border-line bg-panel p-6 shadow-[var(--shadow-card)]">
        <div className="flex items-center gap-4">
          <Avatar user={user} size={56} />
          <div>
            <h2 className="display-font text-2xl font-bold text-ink">Welcome, {user.login}</h2>
            <p className="mt-1 text-sm text-muted">Manage your apps on FreeAppStore</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <StatCard label="Apps" value={apps.length} />
        <StatCard label="Platform" value="Free" />
        <StatCard label="License" value="MIT" />
      </div>

      <div>
        <div className="flex items-center justify-between mb-4">
          <h3 className="display-font text-xl font-bold text-ink">Your Apps</h3>
          <button
            onClick={onPublish}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            + Publish New App
          </button>
        </div>

        {error ? (
          <div className="rounded-2xl border border-dashed border-[var(--line-strong)] p-12 text-center">
            <p className="text-ink font-semibold">Couldn't load your apps</p>
            <p className="mt-1 text-sm text-muted">This was a connection or server problem, not an empty account.</p>
            <button onClick={onRetry} className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
              Retry
            </button>
          </div>
        ) : apps.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--line-strong)] p-12 text-center">
            <p className="text-muted">
              No apps yet. Create your first app with{' '}
              <button type="button" onClick={() => navigate('builder')} className="text-accent font-semibold underline bg-transparent border-0 p-0 cursor-pointer">
                VibeCode
              </button>{' '}
              or the CLI.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2">
            {apps.map((a) => (
              <button
                key={a.id}
                onClick={() => onOpenApp(a.id)}
                className="text-left rounded-xl border border-line bg-panel p-4 hover:bg-panel-hover shadow-sm min-h-[5rem]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-ink block truncate">{a.name}</span>
                    <p className="mt-0.5 text-xs text-muted font-mono truncate">{a.id}.freeappstore.online</p>
                    {a.category && <p className="mt-0.5 text-xs text-muted">{a.category}</p>}
                  </div>
                </div>
                <DeployBadge status={deployStatuses === undefined ? undefined : (deployStatuses[a.id] ?? null)} />
              </button>
            ))}
          </div>
        )}
      </div>

      {drafts.length > 0 && (
        <div>
          <h3 className="display-font text-xl font-bold text-ink mb-1">Drafts</h3>
          <p className="text-sm text-muted mb-4">VibeCode projects that are not deployed yet. Open one to keep building.</p>
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2">
            {drafts.map((d) => (
              <button
                key={d.id}
                onClick={() => go(`/build/app/${d.id}`)}
                className="text-left rounded-xl border border-dashed border-[var(--line-strong)] bg-panel p-4 hover:bg-panel-hover"
              >
                <span className="font-semibold text-ink block truncate">{d.name}</span>
                <span className="mt-0.5 text-xs text-muted">Draft</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-line bg-panel p-6">
        <h3 className="text-sm font-semibold text-muted uppercase tracking-wide mb-4">Quick Links</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <QuickLink href="https://freeappstore.online/docs" label="SDK Docs" desc="Auth, KV, rooms, proxy" />
          <QuickLink href={`${BASE}/ui-library`} label="UI Library" desc="Live component preview" />
          <QuickLink href="https://freeappstore.online/guidelines" label="Guidelines" desc="Quality & compliance rules" />
        </div>
      </div>
    </div>
  )
}

function PublishView({ getToken }: { getToken: () => string | null }) {
  return (
    <div className="space-y-8">
      <h2 className="display-font text-2xl font-bold text-ink">Publish an App</h2>

      <div className="grid gap-6 sm:grid-cols-2">
        <div className="rounded-2xl border border-line bg-panel p-6">
          <h3 className="display-font text-lg font-bold text-ink mb-2">VibeCode (AI Builder)</h3>
          <p className="text-sm text-muted mb-4">
            Describe your app in plain English and AI builds it for you. No coding required.
          </p>
          <button
            type="button"
            onClick={() => navigate('builder')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90 border-0 cursor-pointer"
          >
            Open VibeCode
          </button>
        </div>

        <div className="rounded-2xl border border-line bg-panel p-6">
          <h3 className="display-font text-lg font-bold text-ink mb-2">CLI (Local Dev)</h3>
          <p className="text-sm text-muted mb-4">
            Build locally with React + Vite, then publish via the CLI.
          </p>
          <pre className="rounded-lg bg-panel border border-line p-3 text-xs font-mono text-ink overflow-x-auto mb-3">
{`npm i -g @freeappstore/cli
fas init my-app
cd my-app && pnpm install && pnpm dev`}
          </pre>
          <a
            href="https://freeappstore.online/get-started"
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-accent font-medium hover:underline no-underline"
          >
            Full guide &rarr;
          </a>
        </div>
      </div>

      <PublishForm getToken={getToken} />
    </div>
  )
}

function UILibraryView() {
  const mockUser = { id: '1', login: 'demo-user', avatarUrl: 'https://github.com/serge-ivo.png', dateOfBirth: null }
  const noAvatar = { id: '2', login: 'jane', avatarUrl: null, dateOfBirth: null }
  return (
    <div className="space-y-10">
      <div>
        <h2 className="display-font text-2xl font-bold text-ink">UI Component Library</h2>
        <p className="mt-1 text-sm text-muted">
          Live preview of all <code className="text-xs bg-panel px-1.5 py-0.5 rounded">@freeappstore/sdk/ui</code> components.
        </p>
      </div>

      <Section title="Avatar" code="import { Avatar } from '@freeappstore/sdk/ui'">
        <Row label="With avatar"><Avatar user={mockUser} size={32} /><Avatar user={mockUser} size={48} /><Avatar user={mockUser} size={64} /></Row>
        <Row label="Fallback"><Avatar user={noAvatar} size={32} /><Avatar user={null} size={32} /></Row>
      </Section>

      <Section title="ThemeToggle" code="import { ThemeToggle } from '@freeappstore/sdk/ui'">
        <Row label="Interactive"><ThemeToggle /><span className="text-xs text-muted">Cycles: system, light, dark</span></Row>
      </Section>

      <Section title="TextSizeToggle" code="import { TextSizeToggle } from '@freeappstore/sdk/ui'">
        <Row label="Interactive"><TextSizeToggle /><span className="text-xs text-muted">Cycles: default, large, small</span></Row>
      </Section>

      <Section title="SignInButton" code="import { SignInButton } from '@freeappstore/sdk/ui'">
        <Row label="Default"><SignInButton app={fas} /></Row>
        <Row label="Custom label"><SignInButton app={fas} label="Get started" /></Row>
      </Section>

      <Section title="ProfileMenu" code="import { ProfileMenu } from '@freeappstore/sdk/ui'">
        <Row label="Live (requires sign-in)">
          <ProfileMenu app={fas} />
          <span className="text-xs text-muted">Sign in to see the avatar dropdown</span>
        </Row>
      </Section>

      <Section title="ProfilePage" code="import { ProfilePage } from '@freeappstore/sdk/ui'">
        <div className="border border-line rounded-xl overflow-hidden max-h-[500px] overflow-y-auto">
          <ProfilePage app={fas} />
        </div>
      </Section>

      <Section title="FasShell" code="import { FasShell } from '@freeappstore/sdk/ui'">
        <div className="h-[300px] border border-line rounded-xl overflow-hidden">
          <div className="h-[166.67%] w-[166.67%] origin-top-left scale-[0.6]">
            <FasShell app={fas} appName="Demo App">
              <div className="p-8 text-center text-muted">
                Your app content goes here
              </div>
            </FasShell>
          </div>
        </div>
      </Section>
    </div>
  )
}

function StatCard({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-xl border border-line bg-panel p-4">
      <p className="text-xs font-semibold text-muted uppercase tracking-wide">{label}</p>
      <p className="mt-1 display-font text-2xl font-bold text-ink">{value}</p>
    </div>
  )
}

function QuickLink({ href, label, desc }: { href: string; label: string; desc: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="rounded-xl border border-line p-3 hover:bg-panel-hover no-underline block">
      <p className="font-semibold text-sm text-ink">{label}</p>
      <p className="text-xs text-muted mt-0.5">{desc}</p>
    </a>
  )
}

function Section({ title, code, children }: { title: string; code: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-panel overflow-hidden">
      <div className="px-5 py-4 border-b border-line">
        <h3 className="text-lg font-bold text-ink">{title}</h3>
        <code className="text-xs text-muted font-mono">{code}</code>
      </div>
      <div className="px-5 py-4 space-y-4">{children}</div>
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold text-muted uppercase tracking-wide mb-2">{label}</p>
      <div className="flex items-center gap-3 flex-wrap">{children}</div>
    </div>
  )
}

/**
 * Deploy badge for one app in the dashboard list (#32).
 *
 * The status is handed in rather than fetched here: the dashboard makes ONE
 * authenticated call for every app it owns. This used to be an unauthenticated
 * GitHub API call per badge on every render, which rate-limited on any account
 * with a real number of apps — and when it did, the badge silently vanished
 * rather than admitting it had no idea.
 *
 * `undefined` means the map hasn't arrived yet (render nothing, avoid a flash
 * of "unavailable"); an explicit `null` means we looked and came up empty.
 */
function DeployBadge({ status }: { status: DeployStatus | null | undefined }) {
  if (status === undefined) return null
  const badge = deriveBadge(status)
  const timeAgo = badge.at ? formatTimeAgo(new Date(badge.at)) : ''
  const pill = (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${TONE_BG[badge.tone]}`}>
      {badge.label}
    </span>
  )
  return (
    <div className="flex items-center gap-1.5 mt-1.5">
      {/* A failure links straight to the run that failed, not the repo's
          Actions tab — the creator should not have to go hunting. */}
      {badge.tone === 'failure' && badge.href ? (
        <a
          href={badge.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="no-underline hover:opacity-80"
          title="Open the failed run on GitHub"
        >
          {pill}
        </a>
      ) : (
        pill
      )}
      {timeAgo && <span className="text-[10px] text-muted">{timeAgo}</span>}
    </div>
  )
}
