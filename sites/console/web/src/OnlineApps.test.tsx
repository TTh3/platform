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
