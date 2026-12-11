import { useCallback, useEffect, useRef, useState } from 'react'
import { API_URL, authHeaders } from './builder/lib/api'

interface OnlineSession {
  app_id: string
  session_id: string
  label: string
  expiresAt: number
  mode?: 'while-open'
  tools: string[]
  name?: string
  client?: {
    browser: 'Chrome' | 'Edge' | 'Opera' | 'Firefox' | 'Safari' | 'Samsung Internet' | 'Unknown'
    os: 'Windows' | 'macOS' | 'macOS or iPadOS' | 'iOS' | 'iPadOS' | 'Android' | 'ChromeOS' | 'Linux' | 'Unknown'
    deviceType: 'computer' | 'phone' | 'tablet' | 'computer-or-tablet' | 'unknown'
  }
}
interface AccessState {
  paused: boolean
  pausedApps: string[]
  sessions: OnlineSession[]
}
type Action =
  | { action: 'disconnect'; app_id: string; session_id: string }
  | { action: 'rename_session'; app_id: string; session_id: string; name: string }
  | { action: 'pause_app' | 'allow_app'; app_id: string }
  | { action: 'pause_all' | 'allow_all' }

const APP_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const SESSION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const BROWSERS = ['Chrome', 'Edge', 'Opera', 'Firefox', 'Safari', 'Samsung Internet', 'Unknown']
const SYSTEMS = ['Windows', 'macOS', 'macOS or iPadOS', 'iOS', 'iPadOS', 'Android', 'ChromeOS', 'Linux', 'Unknown']
const DEVICE_NAMES = { computer: 'Computer', phone: 'Phone', tablet: 'Tablet', 'computer-or-tablet': 'Computer or tablet', unknown: 'Unknown device type' }
const validName = (name: unknown): name is string => typeof name === 'string' && name.trim().length > 0 && name.length <= 64 && !/[\u0000-\u001f\u007f-\u009f]/.test(name)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function validClient(client: unknown): boolean {
  return record(client) && typeof client.browser === 'string' && BROWSERS.includes(client.browser) &&
    typeof client.os === 'string' && SYSTEMS.includes(client.os) && typeof client.deviceType === 'string' && Object.hasOwn(DEVICE_NAMES, client.deviceType)
}
function accessState(value: unknown): AccessState {
  if (!record(value) || typeof value.paused !== 'boolean' || !Array.isArray(value.pausedApps) ||
    !value.pausedApps.every(id => typeof id === 'string' && APP_ID.test(id)) || !Array.isArray(value.sessions) ||
    !value.sessions.every(session => record(session) && typeof session.app_id === 'string' && APP_ID.test(session.app_id) &&
      typeof session.session_id === 'string' && SESSION_ID.test(session.session_id) && typeof session.label === 'string' &&
      typeof session.expiresAt === 'number' && Number.isFinite(session.expiresAt) &&
      (session.name === undefined || validName(session.name)) && (session.client === undefined || validClient(session.client)) &&
      (session.mode === undefined || session.mode === 'while-open') && Array.isArray(session.tools) &&
      session.tools.every(name => typeof name === 'string')))
    throw new Error('invalid_response')
  return value as unknown as AccessState
}

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const button = 'min-h-11 rounded-lg border border-line px-3 py-2 text-sm font-semibold text-ink hover:bg-panel-hover disabled:opacity-50 disabled:cursor-wait cursor-pointer'

function SessionName({ session, busy, rename }: { session: OnlineSession; busy: boolean; rename: (name: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const displayName = session.name || session.label || 'Unnamed device'
  const shortId = session.session_id.slice(0, 8)
  if (!editing) return <button type="button" disabled={busy} aria-label={`Rename ${session.app_id} ${displayName} ${shortId}`} onClick={() => { setName(displayName); setEditing(true) }} className={button}>Rename</button>
  return <form className="w-full min-w-0 space-y-2" onSubmit={async event => {
    event.preventDefault()
    if (!busy && validName(name.trim()) && await rename(name.trim())) setEditing(false)
  }}>
    <label htmlFor={`connection-name-${session.session_id}`} className="block text-xs font-medium text-muted">Connection name</label>
    <input id={`connection-name-${session.session_id}`} value={name} onChange={event => setName(event.target.value)} maxLength={64} disabled={busy} autoFocus className="min-h-11 w-full min-w-0 rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink" />
    <p className="text-xs text-muted">This name lasts for this connection only. Reconnecting creates a new connection.</p>
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={busy || !validName(name.trim())} className={button}>Save name</button>
      <button type="button" disabled={busy} onClick={() => setEditing(false)} className={button}>Cancel</button>
    </div>
  </form>
}

/** Reset before rendering another account; no previous identity's session metadata can flash. */
export function OnlineApps({ accountId, getToken }: { accountId: string; getToken: () => string | null }) {
  return <AccountOnlineApps key={accountId} getToken={getToken} />
}

function AccountOnlineApps({ getToken }: { getToken: () => string | null }) {
  const [data, setData] = useState<AccessState | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const sequence = useRef(0)

  const request = useCallback(async (action?: Action) => {
    const id = ++sequence.current
    const token = getToken()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (!token) throw new Error('signed_out')
      const response = await fetch(`${API_URL}/v1/runtime/control`, {
        method: action ? 'POST' : 'GET',
        headers: authHeaders(token),
        cache: 'no-store',
        ...(action ? { body: JSON.stringify(action) } : {}),
      })
      if (!response.ok) throw new Error(response.status === 401 ? 'signed_out' : 'request_failed')
      const next = accessState(await response.json())
      if (sequence.current !== id || getToken() !== token) return false
      setData(next)
      setCheckedAt(Date.now())
      if (action) setNotice(action.action === 'disconnect' ? 'Connection disconnected.' :
        action.action === 'rename_session' ? 'Connection name saved for this connection.' :
        action.action === 'pause_all' ? 'All remote app access is paused.' :
          action.action === 'pause_app' ? `Remote access to ${action.app_id} is paused.` :
            'Access is allowed again. Apps still need their own AI access enabled.')
      return true
    } catch (cause) {
      if (sequence.current !== id || getToken() !== token) return false
      setError(cause instanceof Error && cause.message === 'signed_out' ? 'Sign in again to manage your online apps.' :
        action ? 'Could not confirm the change. Refresh to check the current connections before trying again.' :
          'Could not load your online apps. Refresh to try again.')
      // A failed operation may have reached the server. The previous snapshot must
      // not keep offering contradictory stop/resume controls until checked again.
      if (action) setData(null)
      return false
    } finally {
      if (sequence.current === id) setBusy(false)
    }
  }, [getToken])

  useEffect(() => {
    void request()
    return () => { sequence.current++ }
  }, [request])

  const sessions = data?.sessions.filter(session => session.expiresAt > Date.now()) ?? []
  const apps = [...new Set(sessions.map(session => session.app_id))].sort()

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="display-font text-2xl font-bold text-ink">Online apps</h1>
          <p className="mt-1 text-sm text-muted">Your open apps offering remote AI access.</p>
        </div>
        <button type="button" onClick={() => void request()} disabled={busy} className={button}>Refresh</button>
      </div>
      <p className="text-sm text-muted">This shows connection details, not app contents. An assistant also needs its own live app permissions to read or change data.</p>
      {checkedAt && <p className="text-xs text-muted">Last checked {when(checkedAt)}. Refresh to see apps opened or closed since then.</p>}
      {busy && <p role="status" className="text-sm text-muted">{data ? 'Updating connections…' : 'Checking online apps…'}</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {notice && <p role="status" className="text-sm text-success">{notice}</p>}
      {data && <>
        <section aria-labelledby="remote-access-heading" className="rounded-2xl border border-line bg-panel p-4 space-y-3">
          <h2 id="remote-access-heading" className="font-semibold text-ink">Remote app access</h2>
          <p className="text-sm text-muted">{data.paused ? 'Paused for your account. Apps cannot connect, including automatically, until you allow access again.' : 'Apps can connect when you enable AI access in them.'}</p>
          <button type="button" disabled={busy} onClick={() => void request({ action: data.paused ? 'allow_all' : 'pause_all' })} className={button}>
            {data.paused ? 'Allow app access again' : 'Pause all app access'}
          </button>
          <p className="text-xs text-muted">Pausing stops connections without deleting app data. Allowing access does not open an app or turn on its AI access setting.</p>
        </section>
        <section aria-labelledby="connected-apps-heading" className="space-y-3">
          <h2 id="connected-apps-heading" className="font-semibold text-ink">Available app sessions ({sessions.length})</h2>
          <p className="text-xs text-muted">Browser and device details are reported by each app browser. Some browsers hide details, so these may not identify an exact device.</p>
          {sessions.length === 0 && <p className="text-sm text-muted">No app sessions were available when checked. Open an app and enable its remote AI access, then refresh.</p>}
          {apps.map(appId => <div key={appId} className="rounded-2xl border border-line bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0"><h3 className="font-semibold break-all text-ink">{appId}</h3><p className="text-xs break-all text-muted">{appId}.freeappstore.online</p></div>
              <button type="button" disabled={busy} aria-label={`Pause ${appId}`} onClick={() => void request({ action: 'pause_app', app_id: appId })} className={button}>Pause app</button>
            </div>
            <ul className="divide-y divide-line">
              {sessions.filter(session => session.app_id === appId).map(session => <li key={session.session_id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium break-words text-ink">{session.name || session.label || 'Unnamed device'}</p>
                  {session.client ? <p className="text-xs text-muted">{session.client.browser === 'Unknown' ? 'Unknown browser' : session.client.browser} · {session.client.os === 'Unknown' ? 'Unknown operating system' : session.client.os} · {DEVICE_NAMES[session.client.deviceType]}</p> : <p className="text-xs text-muted">Browser and device details unavailable. Reconnect the app to report them.</p>}
                  <p className="text-xs text-muted">{session.mode === 'while-open' ? 'Automatic while open' : 'Temporary connection'} · {session.tools.length} exposed tools</p>
                  <p className="text-xs text-muted">Expires {when(session.expiresAt)}</p>
                  <p className="text-xs font-mono text-muted">Connection {session.session_id.slice(0, 8)}</p>
                </div>
                <div className="flex min-w-0 w-full flex-wrap gap-2 sm:w-auto">
                  <SessionName session={session} busy={busy} rename={name => request({ action: 'rename_session', app_id: appId, session_id: session.session_id, name })} />
                  <button type="button" disabled={busy} aria-label={`Disconnect ${appId} ${session.name || session.label || 'Unnamed device'} ${session.session_id.slice(0, 8)}`} onClick={() => void request({ action: 'disconnect', app_id: appId, session_id: session.session_id })} className={button}>Disconnect</button>
                </div>
              </li>)}
            </ul>
          </div>)}
          <p className="text-xs text-muted">Disconnect stops one connection. Pause app also blocks new connections for that app, including after it reloads, until you allow it below.</p>
        </section>
        {data.pausedApps.length > 0 && <section aria-labelledby="paused-apps-heading" className="space-y-3">
          <h2 id="paused-apps-heading" className="font-semibold text-ink">Paused apps</h2>
          <ul className="divide-y divide-line rounded-2xl border border-line bg-panel">
            {data.pausedApps.map(appId => <li key={appId} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <span className="min-w-0 break-all font-medium text-ink">{appId}</span>
              <button type="button" disabled={busy || data.paused} aria-label={`Allow ${appId}`} onClick={() => void request({ action: 'allow_app', app_id: appId })} className={button}>Allow app</button>
            </li>)}
          </ul>
          {data.paused && <p className="text-xs text-muted">Allow account access first, then choose which paused apps to allow.</p>}
        </section>}
      </>}
    </div>
  )
}
