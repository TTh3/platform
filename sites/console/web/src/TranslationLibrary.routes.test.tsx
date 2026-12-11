// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@freeappstore/sdk', () => ({ initApp: () => ({ auth: { token: null, signIn: vi.fn(), signOut: vi.fn() } }) }))
vi.mock('@freeappstore/sdk/hooks', () => ({ useAuth: () => ({ user: null, loading: true }) }))
vi.mock('@freeappstore/sdk/ui', () => ({ ThemeToggle: () => null }))
vi.mock('./AppDetail', () => ({ AppDetail: () => null }))
vi.mock('./PublishForm', () => ({ PublishForm: () => null }))
vi.mock('./GeneratePage', () => ({ GeneratePage: () => null }))
vi.mock('./Landing', () => ({ Landing: () => <p>Sign in landing</p> }))
vi.mock('./AudioLibrary', () => ({ AudioLibrary: () => <p>Public audio collection</p> }))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.resetModules()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [], nextCursor: null, counts: { total: 0, audioPairs: 0, sourceAudio: 0, targetAudio: 0 }, languages: [], sources: [] })))
})
afterEach(() => { act(() => root.unmount()); container.remove(); history.replaceState(null, '', '/'); vi.unstubAllGlobals() })

it.each(['/app/translations', '/translations'])('opens %s while signed out and auth is still loading', async path => {
  history.replaceState(null, '', path)
  const { default: App } = await import('./App')
  await act(async () => { root.render(<App />); for (let i = 0; i < 15; i++) await Promise.resolve() })
  expect(container.querySelector('h1')!.textContent).toBe('Translations')
  expect(container.textContent).not.toContain('Sign in landing')
  expect(container.querySelector('a[aria-current="page"]')!.textContent).toBe('Translations')
  const library = [...container.querySelectorAll('a')].find(link => link.textContent === 'Library')!
  expect(library.pathname).toBe(path.startsWith('/app/') ? '/app/library' : '/library')
})

it.each(['/app/library', '/app/audio-library'])('preserves %s, opens audio and links to public translations', async path => {
  history.replaceState(null, '', path)
  const { default: App } = await import('./App')
  await act(async () => root.render(<App />))
  expect(location.pathname).toBe(path)
  expect(container.textContent).toContain('Public audio collection')
  const tab = container.querySelector<HTMLAnchorElement>('nav[aria-label="Library collections"] a[href="/app/translations"]')!
  expect(tab).not.toBeNull()
  await act(async () => { tab.click(); for (let i = 0; i < 15; i++) await Promise.resolve() })
  expect(location.pathname).toBe('/app/translations')
  expect(container.querySelector('h1')!.textContent).toBe('Translations')
})
