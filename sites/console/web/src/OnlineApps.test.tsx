// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OnlineApps } from './OnlineApps'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
const getToken = () => 'account-token'
const session = {
  app_id: 'calories', session_id: '12345678-1234-1234-1234-123456789abc', label: 'My phone',
  expiresAt: Date.now() + 600_000, mode: 'while-open', tools: ['get_day', 'add_entry'],
}
const snapshot = { paused: false, pausedApps: [] as string[], sessions: [session] }
const empty = { ...snapshot, sessions: [] }
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent === text)!
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('reads account session metadata and excludes expired sessions without polling or device calls', async () => {
  const pending = deferred<Response>()
  const fetcher = vi.fn(() => pending.promise)
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  expect(container.textContent).toContain('Checking online apps…')
  expect(container.textContent).not.toContain('No app sessions')
  pending.resolve(Response.json({ ...snapshot, sessions: [session, { ...session, session_id: '22345678-1234-1234-1234-123456789abc', expiresAt: Date.now() - 1 }] }))
  await flush()
  expect(container.textContent).toContain('Available app sessions (1)')
  expect(container.textContent).toContain('My phone')
  expect(container.textContent).toContain('Automatic while open · 2 exposed tools')
  expect(container.textContent).toContain('Last checked')
  expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://api.freeappstore.online/v1/runtime/control', {
    method: 'GET', headers: { Authorization: 'Bearer account-token', 'Content-Type': 'application/json' }, cache: 'no-store',
  })
})

it('targets an exact app and connection for disconnect and disables duplicate operations while pending', async () => {
  const change = deferred<Response>()
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => init.method === 'POST' ? change.promise : Response.json(snapshot))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  await act(async () => button('Disconnect').click())
  expect(JSON.parse(fetcher.mock.calls[1]![1].body as string)).toEqual({
    action: 'disconnect', app_id: 'calories', session_id: session.session_id,
  })
  expect([...container.querySelectorAll('button')].every(item => item.disabled)).toBe(true)
  await act(async () => button('Disconnect').click())
  expect(fetcher).toHaveBeenCalledTimes(2)
  change.resolve(Response.json(empty))
  await flush()
  expect(container.textContent).toContain('Connection disconnected.')
  expect(container.textContent).toContain('No app sessions were available when checked')
  expect(container.textContent).not.toContain('My phone')
})

it('pauses one app across reconnects, allows it separately and pauses all access without pretending to reopen apps', async () => {
  let current = snapshot
  const actions: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      const action = JSON.parse(init.body as string)
      actions.push(action)
      if (action.action === 'pause_app') current = { paused: false, pausedApps: ['calories'], sessions: [] }
      if (action.action === 'allow_app') current = empty
      if (action.action === 'pause_all') current = { ...empty, paused: true, pausedApps: ['calories'] }
      if (action.action === 'allow_all') current = { ...empty, pausedApps: ['calories'] }
    }
    return Response.json(current)
  }))
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  await act(async () => button('Pause app').click())
  expect(container.textContent).toContain('Remote access to calories is paused.')
  expect(container.textContent).toContain('Paused apps')
  expect(container.textContent).not.toContain('My phone')
  await act(async () => button('Allow app').click())
  expect(container.textContent).toContain('Apps still need their own AI access enabled.')
  expect(container.textContent).toContain('Available app sessions (0)')
  await act(async () => button('Pause all app access').click())
  expect(container.textContent).toContain('Paused for your account')
  expect(button('Allow app').disabled).toBe(true)
  await act(async () => button('Allow app access again').click())
  expect(button('Allow app').disabled).toBe(false)
  expect(actions).toEqual([
    { action: 'pause_app', app_id: 'calories' }, { action: 'allow_app', app_id: 'calories' },
    { action: 'pause_all' }, { action: 'allow_all' },
  ])
})

it.each([Response.json({ error: 'unavailable' }, { status: 503 }), Response.json({})])('does not turn failed or invalid responses into an empty account', async response => {
  const fetcher = vi.fn().mockResolvedValueOnce(response).mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not load')
  expect(container.textContent).not.toContain('No app sessions')
  expect(container.textContent).not.toContain('Pause all app access')
  await act(async () => button('Refresh').click())
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain('No app sessions')
})

it('requires a fresh snapshot after an uncertain change and never retries the operation automatically', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(snapshot)).mockRejectedValueOnce(new Error('connection lost')).mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  await act(async () => button('Disconnect').click())
  expect(container.textContent).toContain('Could not confirm the change')
  expect(container.textContent).not.toContain('My phone')
  expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async () => button('Refresh').click())
  expect(fetcher.mock.calls[2]![1].method).toBe('GET')
  expect(container.textContent).toContain('No app sessions')
})

it('clears old account metadata immediately and ignores a late previous-account response', async () => {
  const oldRefresh = deferred<Response>()
  const nextLoad = deferred<Response>()
  let token = 'one'
  const tokenNow = () => token
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(snapshot)).mockReturnValueOnce(oldRefresh.promise).mockReturnValueOnce(nextLoad.promise)
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="one" getToken={tokenNow} />))
  await act(async () => button('Refresh').click())
  token = 'two'
  await act(async () => root.render(<OnlineApps accountId="two" getToken={tokenNow} />))
  expect(container.textContent).not.toContain('My phone')
  expect(container.textContent).toContain('Checking online apps')
  nextLoad.resolve(Response.json(empty))
  await flush()
  oldRefresh.resolve(Response.json(snapshot))
  await flush()
  expect(container.textContent).not.toContain('My phone')
  expect(container.textContent).toContain('No app sessions')
  expect(fetcher.mock.calls[2]![1].headers.Authorization).toBe('Bearer two')
})

const secondSession = {
  ...session, session_id: '22345678-1234-1234-1234-123456789abc', label: 'My browser',
  client: { browser: 'Firefox', os: 'Windows', deviceType: 'computer' },
}
const twoBrowsers = { ...snapshot, sessions: [
  { ...session, label: 'My browser', client: { browser: 'Chrome', os: 'macOS', deviceType: 'computer' } },
  secondSession,
] }
const enterName = async (value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

it('distinguishes same-label sessions using browser reports and keeps uncertain devices honest', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...twoBrowsers, sessions: [
    ...twoBrowsers.sessions,
    { ...session, session_id: '32345678-1234-1234-1234-123456789abc', client: { browser: 'Safari', os: 'macOS or iPadOS', deviceType: 'computer-or-tablet' } },
    { ...session, session_id: '42345678-1234-1234-1234-123456789abc', client: { browser: 'Unknown', os: 'Unknown', deviceType: 'unknown' } },
  ] })))
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  expect(container.textContent).toContain('Chrome · macOS · Computer')
  expect(container.textContent).toContain('Firefox · Windows · Computer')
  expect(container.textContent).toContain('Safari · macOS or iPadOS · Computer or tablet')
  expect(container.textContent).toContain('Unknown browser · Unknown operating system · Unknown device type')
  expect(container.textContent).toContain('Some browsers hide details')
  expect(container.textContent).toContain('Connection 12345678')
  expect(container.textContent).toContain('Connection 22345678')
})

it('shows missing legacy browser details without interrupting the existing connection', async () => {
  const fetcher = vi.fn(async () => Response.json(snapshot))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  expect(container.textContent).toContain('Browser and device details unavailable. Reconnect the app to report them.')
  expect(container.textContent).toContain('Available app sessions (1)')
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('renames only the chosen same-label connection and saves a trimmed, bounded name', async () => {
  const save = deferred<Response>()
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => init.method === 'POST' ? save.promise : Response.json(twoBrowsers))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Rename calories My browser 22345678"]')!.click())
  expect(container.querySelector('label')?.textContent).toBe('Connection name')
  expect(container.querySelector('input')?.maxLength).toBe(64)
  expect(container.textContent).toContain('This name lasts for this connection only')
  await enterName('  Work laptop  ')
  await act(async () => button('Save name').click())
  expect(JSON.parse(fetcher.mock.calls[1]![1].body as string)).toEqual({ action: 'rename_session', app_id: 'calories', session_id: secondSession.session_id, name: 'Work laptop' })
  expect(button('Save name').disabled).toBe(true)
  save.resolve(Response.json({ ...twoBrowsers, sessions: [twoBrowsers.sessions[0], { ...secondSession, name: 'Work laptop' }] }))
  await flush()
  expect(container.textContent).toContain('Connection name saved for this connection.')
  expect(container.querySelector('input')).toBeNull()
  expect(container.querySelector('button[aria-label="Disconnect calories Work laptop 22345678"]')).not.toBeNull()
  expect(container.querySelector('button[aria-label="Disconnect calories My browser 12345678"]')).not.toBeNull()
  expect(container.textContent).toContain('Firefox · Windows · Computer')
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('cancels a rename without sending it and refuses empty or control-character names', async () => {
  const fetcher = vi.fn(async () => Response.json(snapshot))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  await act(async () => button('Rename').click())
  await enterName('  ')
  expect(button('Save name').disabled).toBe(true)
  await enterName('Bad\u0007name')
  expect(button('Save name').disabled).toBe(true)
  await act(async () => button('Cancel').click())
  expect(container.querySelector('input')).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not announce a failed rename as saved or retry it without checking state', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(snapshot)).mockResolvedValueOnce(Response.json({ error: 'session_unavailable' }, { status: 404 })).mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="user-one" getToken={getToken} />))
  await act(async () => button('Rename').click())
  await enterName('Phone')
  await act(async () => button('Save name').click())
  expect(container.textContent).toContain('Could not confirm the change')
  expect(container.textContent).not.toContain('Connection name saved')
  expect(container.querySelector('input')).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async () => button('Refresh').click())
  expect(fetcher.mock.calls[2]![1].method).toBe('GET')
})

it('ignores a rename response from the previous account after a switch', async () => {
  const rename = deferred<Response>()
  let token = 'one'
  const tokenNow = () => token
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(snapshot)).mockReturnValueOnce(rename.promise).mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal('fetch', fetcher)
  await act(async () => root.render(<OnlineApps accountId="one" getToken={tokenNow} />))
  await act(async () => button('Rename').click())
  await enterName('Private old name')
  await act(async () => button('Save name').click())
  token = 'two'
  await act(async () => root.render(<OnlineApps accountId="two" getToken={tokenNow} />))
  rename.resolve(Response.json({ ...snapshot, sessions: [{ ...session, name: 'Private old name' }] }))
  await flush()
  expect(container.textContent).not.toContain('Private old name')
  expect(container.textContent).not.toContain('Connection name saved')
  expect(container.textContent).toContain('No app sessions')
})
