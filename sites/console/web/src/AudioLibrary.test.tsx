// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AudioLibrary } from './AudioLibrary'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
const clip = { clipId: 'one', text: '你好', profileId: 'zh-test', createdAt: 1, state: 'pending' }
const counts = { total: 250, ready: 1, pending: 249, unavailable: 0 }
const page = (clips: unknown[] = [clip], nextCursor: string | null = null) => ({ clips, nextCursor, counts })
const json = (body: unknown) => new Response(JSON.stringify(body))
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label)!
const mockFetch = (list: (url: URL) => Response | Promise<Response>) => {
  const mock = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/profiles')
    ? json({ profiles: [{ id: 'zh-test', language: 'zh', voice: 'yunxi' }] })
    : list(new URL(url)))
  vi.stubGlobal('fetch', mock)
  return mock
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

it('shows real catalog totals, pending text, and ready playback without credentials', async () => {
  const fetch = mockFetch(() => json(page([clip, { ...clip, clipId: 'two', text: 'Hello', state: 'ready', url: '/v1/generation/speech/two/audio/a.m4a', durationMs: 1200, review: 'unreviewed' }])))
  await act(async () => root.render(<AudioLibrary />))
  await flush()
  expect(container.textContent).toContain('250')
  expect(container.textContent).toContain('你好')
  expect(container.textContent).toContain('Awaiting generation')
  expect(container.textContent).toContain('Not yet reviewed')
  expect(container.querySelectorAll('audio')).toHaveLength(1)
  expect(container.querySelector('audio')!.src).toBe('https://api.freeappstore.online/v1/generation/speech/two/audio/a.m4a')
  expect(fetch.mock.calls.every(([, init]) => !new Headers(init?.headers).has('Authorization'))).toBe(true)
})

it('pages results, then resets pagination when filtering status', async () => {
  const fetch = mockFetch(url => json(url.searchParams.get('state') === 'ready' ? page([])
    : url.searchParams.has('cursor') ? page([{ ...clip, clipId: 'two', text: '再见' }]) : page([clip], 'one')))
  await act(async () => root.render(<AudioLibrary />))
  await flush()
  act(() => button('Load more clips').click())
  await flush()
  expect(container.querySelectorAll('article')).toHaveLength(2)
  const select = container.querySelector('select')!
  act(() => { select.value = 'ready'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
  expect(container.querySelectorAll('article')).toHaveLength(0)
  expect(container.textContent).toContain('No clips match')
  const last = new URL(fetch.mock.calls.at(-1)![0])
  expect(last.searchParams.get('state')).toBe('ready')
  expect(last.searchParams.has('cursor')).toBe(false)
})

it('reports failures as errors and retries rather than displaying an empty library', async () => {
  let fail = true
  mockFetch(() => fail ? new Response('unavailable', { status: 503 }) : json(page()))
  await act(async () => root.render(<AudioLibrary />))
  await flush()
  expect(container.querySelector('[role="alert"]')!.textContent).toContain("Couldn't load")
  expect(container.textContent).not.toContain('No clips match')
  fail = false
  act(() => button('Try again').click())
  await flush()
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain('你好')
})

it('ignores an old response when filters change during a request', async () => {
  let resolveOld!: (value: Response) => void
  mockFetch(url => url.searchParams.get('state') === 'ready' ? json(page([])) : new Promise(resolve => { resolveOld = resolve }))
  await act(async () => root.render(<AudioLibrary />))
  await flush()
  const select = container.querySelector('select')!
  act(() => { select.value = 'ready'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
  await act(async () => resolveOld(json(page())))
  await flush()
  expect(container.textContent).toContain('No clips match')
  expect(container.querySelector('article')).toBeNull()
})
