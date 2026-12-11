// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const auth = vi.hoisted(() => ({ user: { id: 'user-one', login: 'test-user', avatarUrl: null } as { id: string; login: string; avatarUrl: null } | null, loading: false }))
vi.mock('@freeappstore/sdk', () => ({ initApp: () => ({ auth: { token: 'console-token', signIn: vi.fn(), signOut: vi.fn() } }) }))
vi.mock('@freeappstore/sdk/hooks', () => ({ useAuth: () => auth }))
vi.mock('@freeappstore/sdk/ui', () => ({ ThemeToggle: () => null }))
vi.mock('./AppDetail', () => ({ AppDetail: () => null }))
vi.mock('./PublishForm', () => ({ PublishForm: () => null }))
vi.mock('./GeneratePage', () => ({ GeneratePage: () => null }))
vi.mock('./Landing', () => ({ Landing: () => <p>Sign in landing</p> }))
vi.mock('./AudioLibrary', () => ({ AudioLibrary: () => null }))
vi.mock('./TranslationLibrary', () => ({ TranslationLibrary: () => null }))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.resetModules()
  auth.user = { id: 'user-one', login: 'test-user', avatarUrl: null }
  auth.loading = false
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ paused: false, pausedApps: [], sessions: [] })))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

it.each(['/app/online-apps', '/online-apps'])('opens the authenticated Online apps page at %s with matching navigation', async path => {
  history.replaceState(null, '', path)
  const { default: App } = await import('./App')
  await act(async () => { root.render(<App />); for (let i = 0; i < 15; i++) await Promise.resolve() })
  expect(container.querySelector('h1')?.textContent).toBe('Online apps')
  expect(container.querySelector(`nav a[href="${path}"]`)?.className).toContain('text-accent')
  expect(container.textContent).toContain('No app sessions')
})

it('requires sign-in before requesting private connection metadata', async () => {
  auth.user = null
  history.replaceState(null, '', '/app/online-apps')
  const { default: App } = await import('./App')
  await act(async () => root.render(<App />))
  expect(container.textContent).toContain('Sign in landing')
  expect(fetch).not.toHaveBeenCalled()
})
