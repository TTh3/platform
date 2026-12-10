// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AudioLibrary } from './AudioLibrary'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
const clip = { id: 'shared:one', clipId: 'one', text: '你好', profileId: 'zh-test', createdAt: 1, state: 'pending', origin: 'shared', appId: null, key: null, textChars: 2, model: 'kokoro', modelVersion: 'v1.0', voice: 'zm_yunxi', language: 'zh' }
const counts = { total: 250, ready: 1, pending: 249, unavailable: 0 }
const page = (clips: unknown[] = [clip], nextCursor: string | null = null) => ({ clips, nextCursor, counts, apps: [{ id: 'books', name: 'Books', count: 197 }], voices: ['af_heart', 'zm_yunxi'] })
const json = (body: unknown) => new Response(JSON.stringify(body))
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label)!
const mockFetch = (list: (url: URL) => Response | Promise<Response>) => {
  const mock = vi.fn(async (url: string, _init?: RequestInit) => list(new URL(url)))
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
  const fetch = mockFetch(() => json(page([clip, { ...clip, id: 'shared:two', clipId: 'two', text: 'Hello', state: 'ready', url: '/v1/generation/speech/two/audio/a.m4a', durationMs: 1200, review: 'unreviewed' }])))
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
    : url.searchParams.has('cursor') ? page([{ ...clip, id: 'shared:two', clipId: 'two', text: '再见' }]) : page([clip], 'one')))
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


it('indexes existing app recordings with source, needs-changes review, and app filtering', async () => {
  const fetch = mockFetch(() => json(page([{ ...clip, id: 'app:book-one', clipId: null, origin: 'app', appId: 'books', key: 'chapter-1', text: 'A chapter', textChars: 6000, state: 'ready', url: '/v1/apps/books/generation/artifacts/one?v=hash', durationMs: null, review: 'needs_changes' }])))
  await act(async () => root.render(<AudioLibrary />))
  await flush()
  expect(container.querySelector('article a')!.getAttribute('href')).toBe('https://books.freeappstore.online')
  expect(container.textContent).toContain('Needs changes')
  expect(container.textContent).toContain('A chapter…')
  expect(container.textContent).not.toContain('NaN')
  const app = container.querySelector<HTMLSelectElement>('select[aria-label="App"]')!
  act(() => { app.value = 'books'; app.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
  const url = new URL(fetch.mock.calls.at(-1)![0])
  expect(url.pathname).toBe('/v1/generation/library')
  expect(url.searchParams.get('appId')).toBe('books')
  expect(url.searchParams.get('source')).toBe('all')
})


it('filters by voice and shows the origin of earlier app audio', async () => {
  const fetch = mockFetch(() => json(page([{ ...clip, id: 'legacy:books:one', clipId: null, origin: 'legacy', appId: 'books', key: 'chapter-1', qualityWarning: 'Experimental pronunciation; not approved.', state: 'ready', url: 'https://huggingface.co/datasets/example/resolve/hash/audio.m4a', durationMs: null, review: 'unreviewed' }])))
  await act(async () => root.render(<AudioLibrary />))
  await flush()
  expect(container.querySelector('article')!.textContent).toContain('Earlier app audio')
  expect(container.textContent).toContain('Experimental pronunciation; not approved.')
  expect(container.querySelector('audio')!.src).toContain('https://huggingface.co/')
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Voice"]')!
  act(() => { select.value = 'af_heart'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await flush()
  expect(new URL(fetch.mock.calls.at(-1)![0]).searchParams.get('voice')).toBe('af_heart')
})
