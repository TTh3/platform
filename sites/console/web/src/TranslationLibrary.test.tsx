// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TranslationLibrary } from './TranslationLibrary'
import { LibraryTabs } from './LibraryTabs'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
const entry = {
  id: 'tatoeba:one:two', source: 'tatoeba', sourceText: 'Hello world', targetText: '你好世界', sourceLang: 'eng', targetLang: 'cmn',
  sourceId: 'one', targetId: 'two', sourceUrl: 'https://tatoeba.org/en/sentences/show/one', targetUrl: 'https://tatoeba.org/en/sentences/show/two',
  sourceAttribution: { author: 'Alice', license: 'CC BY 2.0 FR', url: 'https://tatoeba.org/en/user/profile/Alice', licenseUrl: 'https://creativecommons.org/licenses/by/2.0/fr/' },
  targetAttribution: { author: 'Bob', license: 'CC0', url: 'https://tatoeba.org/en/user/profile/Bob' },
  sourceAudio: [{ id: 'audio:one', url: 'https://audio.tatoeba.org/sentences/eng/one.mp3', speaker: 'Carol', license: 'CC BY 4.0', attributionUrl: 'https://tatoeba.org/en/audio/index/one', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', source: 'tatoeba' }],
  targetAudio: [{ id: 'audio:two', url: 'https://upload.wikimedia.org/two.ogg', speaker: 'Dan', license: 'CC0', attributionUrl: 'https://commons.wikimedia.org/wiki/File:two.ogg', source: 'commons' }],
  review: 'unreviewed', importedAt: 1797000000000,
}
const page = (items: unknown[] = [entry], nextCursor: string | null = null) => ({
  items, nextCursor, counts: { total: 1234, audioPairs: 321, sourceAudio: 456, targetAudio: 654 },
  languages: [{ code: 'eng', name: 'English' }, { code: 'cmn', name: 'Mandarin Chinese' }, { code: 'fra', name: 'French' }],
  sources: [{ id: 'tatoeba', name: 'Tatoeba', count: 1000 }, { id: 'fleurs', name: 'FLEURS', count: 234 }],
})
const flush = () => act(async () => { for (let i = 0; i < 15; i++) await Promise.resolve() })
const button = (label: string) => [...container.querySelectorAll('button')].find(element => element.textContent === label)!
function mockFetch(impl: (url: URL) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, _init?: RequestInit) => impl(new URL(url)))
  vi.stubGlobal('fetch', mock)
  return mock
}
function select(label: string, value: string) {
  const element = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  act(() => { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function render() { await act(async () => root.render(<TranslationLibrary />)); await flush() }
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('browses publicly with ISO language defaults, imported counts and separate text and recording attribution', async () => {
  const fetch = mockFetch(() => Response.json(page()))
  await render()
  const url = new URL(fetch.mock.calls[0][0])
  expect(url.pathname).toBe('/v1/translations')
  expect(url.searchParams.get('sourceLang')).toBe('eng')
  expect(url.searchParams.get('targetLang')).toBe('cmn')
  expect(url.searchParams.get('limit')).toBe('50')
  expect(fetch.mock.calls.every(([, init]) => !new Headers(init?.headers).has('Authorization'))).toBe(true)
  expect(container.textContent).toContain((1234).toLocaleString())
  expect(container.textContent).toContain('independent of filters')
  const article = container.querySelector('article')!
  for (const text of ['Hello world', '你好世界', 'Alice', 'Bob', 'Carol', 'Dan', 'CC BY 2.0 FR', 'CC BY 4.0', 'CC0', 'Human recording', 'Not yet reviewed']) expect(article.textContent).toContain(text)
  const links = [...article.querySelectorAll('a')].map(link => link.href)
  for (const link of [entry.sourceUrl, entry.targetUrl, entry.sourceAttribution.url, entry.targetAttribution.url, entry.sourceAudio[0].attributionUrl, entry.targetAudio[0].attributionUrl, entry.sourceAttribution.licenseUrl, entry.sourceAudio[0].licenseUrl]) expect(links).toContain(link)
  const audio = [...article.querySelectorAll('audio')]
  expect(audio.map(element => element.src)).toEqual([entry.sourceAudio[0].url, entry.targetAudio[0].url])
  expect(audio.every(element => element.controls && element.preload === 'none')).toBe(true)
  expect(audio[0].getAttribute('aria-label')).toContain('source')
  expect(audio[1].getAttribute('aria-label')).toContain('translation')
  const pause = vi.spyOn(audio[0], 'pause').mockImplementation(() => {})
  act(() => { audio[0].dispatchEvent(new Event('play')); audio[1].dispatchEvent(new Event('play')) })
  expect(pause).toHaveBeenCalledOnce()
})

it('supports any language, reversed direction and dataset/audio filters', async () => {
  const fetch = mockFetch(() => Response.json(page()))
  await render()
  act(() => button('Swap languages').click()); await flush()
  let url = new URL(fetch.mock.calls.at(-1)![0])
  expect(url.searchParams.get('sourceLang')).toBe('cmn')
  expect(url.searchParams.get('targetLang')).toBe('eng')
  select('Source language', 'fra'); await flush()
  select('Target language', ''); await flush()
  select('Dataset', 'fleurs'); await flush()
  select('Recordings', 'yes'); await flush()
  url = new URL(fetch.mock.calls.at(-1)![0])
  expect(url.searchParams.get('sourceLang')).toBe('fra')
  expect(url.searchParams.get('targetLang')).toBe('')
  expect(url.searchParams.get('source')).toBe('fleurs')
  expect(url.searchParams.get('hasAudio')).toBe('yes')
})

it('avoids requesting the same language on both sides', async () => {
  const fetch = mockFetch(() => Response.json(page()))
  await render()
  select('Source language', 'cmn'); await flush()
  const url = new URL(fetch.mock.calls.at(-1)![0])
  expect(url.searchParams.get('sourceLang')).toBe('cmn')
  expect(url.searchParams.get('targetLang')).toBe('')
})

it('pages and deduplicates entries, then resets cursor and results on filtering', async () => {
  const fetch = mockFetch(url => Response.json(url.searchParams.get('source') === 'fleurs' ? page([]) : url.searchParams.has('cursor') ? page([entry, { ...entry, id: 'three', sourceText: 'Goodbye' }]) : page([entry], 'opaque:cursor')))
  await render()
  act(() => button('Load more translations').click()); await flush()
  expect(container.querySelectorAll('article')).toHaveLength(2)
  expect(new URL(fetch.mock.calls.at(-1)![0]).searchParams.get('cursor')).toBe('opaque:cursor')
  select('Dataset', 'fleurs'); await flush()
  expect(new URL(fetch.mock.calls.at(-1)![0]).searchParams.has('cursor')).toBe(false)
  expect(container.querySelector('article')).toBeNull()
  expect(container.textContent).toContain('No imported translations match')
  expect(container.textContent).toContain('does not generate missing translations or audio')
})

it('searches either text through the API and never generates missing phrases', async () => {
  const fetch = mockFetch(url => Response.json(url.searchParams.get('q') ? page([]) : page()))
  await render()
  const input = container.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'missing phrase')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await flush()
  expect(new URL(fetch.mock.calls.at(-1)![0]).searchParams.get('q')).toBe('missing phrase')
  expect(container.textContent).toContain('No imported translations match')
  expect(fetch.mock.calls.every(([url]) => new URL(url).pathname === '/v1/translations')).toBe(true)
})

it('shows missing human recordings without synthetic audio fallback', async () => {
  mockFetch(() => Response.json(page([{ ...entry, sourceAudio: [], targetAudio: [] }])))
  await render()
  expect(container.querySelector('audio')).toBeNull()
  expect(container.textContent!.match(/No human recording imported for this text/g)).toHaveLength(2)
  expect(container.textContent).toContain('Hello world')
})

it('ignores late responses after filters change', async () => {
  let resolveOld!: (response: Response) => void
  mockFetch(url => url.searchParams.get('hasAudio') === 'yes' ? Response.json(page([])) : new Promise(resolve => { resolveOld = resolve }))
  await render()
  select('Recordings', 'yes'); await flush()
  await act(async () => resolveOld(Response.json(page()))); await flush()
  expect(container.querySelector('article')).toBeNull()
  expect(container.textContent).toContain('No imported translations match')
})

it('keeps loaded results on paging failure and retries the same cursor', async () => {
  let fail = true
  const fetch = mockFetch(url => url.searchParams.has('cursor') ? fail ? new Response('', { status: 503 }) : Response.json(page([entry, { ...entry, id: 'next' }])) : Response.json(page([entry], 'cursor')))
  await render()
  act(() => button('Load more translations').click()); await flush()
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
  expect(container.querySelectorAll('article')).toHaveLength(1)
  fail = false
  act(() => button('Try again').click()); await flush()
  expect(new URL(fetch.mock.calls.at(-1)![0]).searchParams.get('cursor')).toBe('cursor')
  expect(container.querySelectorAll('article')).toHaveLength(2)
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('reports an unavailable API without claiming an empty library', async () => {
  let fail = true
  mockFetch(() => fail ? new Response('', { status: 503 }) : Response.json(page()))
  await render()
  expect(container.querySelector('[role="alert"]')!.textContent).toContain("Couldn't load translations")
  expect(container.textContent).not.toContain('No imported translations match')
  fail = false
  act(() => button('Try again').click()); await flush()
  expect(container.querySelectorAll('article')).toHaveLength(1)
})

it('preserves collection deep links and indicates the current collection', () => {
  act(() => root.render(<LibraryTabs active="translations" />))
  const links = [...container.querySelectorAll('a')]
  expect(links.map(link => link.getAttribute('href'))).toEqual(['/audio-library', '/translations'])
  expect(links[1].getAttribute('aria-current')).toBe('page')
  expect(links[0].getAttribute('aria-current')).toBeNull()
})

it('reports an exact lookup miss explicitly and only sends public read/lookup requests', async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/lookup')) return Response.json({ results: [{ text: 'Missing.', state: 'missing', matches: [] }] })
    expect(init?.method).toBeUndefined()
    return Response.json(page())
  })
  vi.stubGlobal('fetch', fetch)
  await render()
  const input = container.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Missing.')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => button('Look up exact source text').click()); await flush()
  expect(container.textContent).toContain('Missing: no imported translation for this exact source text.')
  expect(container.querySelector('article')).toBeNull()
  expect(fetch.mock.calls.at(-1)![0]).toBe('https://api.freeappstore.online/v1/translations/lookup')
  const init = fetch.mock.calls.at(-1)![1]!
  expect(init.method).toBe('POST')
  expect(JSON.parse(init.body as string)).toEqual({ texts: ['Missing.'], sourceLang: 'eng', targetLang: 'cmn', source: 'all', hasAudio: 'all' })
  expect(new Headers(init.headers).has('Authorization')).toBe(false)
  expect(fetch.mock.calls.every(([url]) => new URL(url).pathname.startsWith('/v1/translations'))).toBe(true)
})

it('shows exact matches with attribution and respects dataset/audio filters without claiming they are missing', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url.endsWith('/lookup') ? Response.json({ results: [{ text: entry.sourceText, state: JSON.parse(init!.body as string).source === 'fleurs' ? 'missing' : 'found', matches: JSON.parse(init!.body as string).source === 'fleurs' ? [] : [entry] }] }) : Response.json(page())))
  await render()
  const input = container.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, entry.sourceText)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => button('Look up exact source text').click()); await flush()
  expect(container.querySelector('article')!.textContent).toContain('Alice')
  expect(container.textContent).toContain('Exact source lookup: Hello world')
  select('Dataset', 'fleurs'); await flush()
  expect(container.querySelector('article')).toBeNull()
  expect(container.textContent).toContain('No imported translations match this exact source text and these filters')
  expect(container.textContent).not.toContain('Missing:')
})

it('warns when exact lookup is capped and shows the server total with filters', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/lookup') ? Response.json({ results: [{ text: entry.sourceText, state: 'found', matches: [entry], total: 42, more: true }] }) : Response.json(page())))
  await render()
  const input = container.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, entry.sourceText)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => button('Look up exact source text').click()); await flush()
  expect(container.textContent).toContain('More exact matches exist')
  expect(container.textContent).toContain('Showing 1 matching pairs of 42')
  select('Dataset', 'fleurs'); await flush()
  expect(container.textContent).toContain('Showing 1 matching pairs of 42')
  expect(container.textContent).toContain('after applying the selected filters')
})

function typeQuery(text: string) {
  const input = container.querySelector<HTMLInputElement>('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('keeps exact text exclusively in the POST body, not the metadata URL', async () => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/lookup')
    ? Response.json({ results: [{ text: 'Private phrase.', state: 'found', matches: [entry], total: 1, more: false }] })
    : Response.json(page()))
  vi.stubGlobal('fetch', fetch)
  await render()
  typeQuery('Private phrase.')
  act(() => button('Look up exact source text').click()); await flush()
  const metadata = fetch.mock.calls.filter(([url]) => !url.endsWith('/lookup'))
  expect(metadata).toHaveLength(2)
  expect(metadata.every(([url]) => !new URL(url).searchParams.get('q'))).toBe(true)
  expect(fetch.mock.calls.some(([url]) => url.includes('Private'))).toBe(false)
  expect(JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/lookup'))![1]!.body as string).texts).toEqual(['Private phrase.'])
})

it('asks the backend to filter exact matches before the cap and uses its filtered total', async () => {
  const filtered = { ...entry, id: 'fleurs:after-cap', source: 'fleurs', sourceText: 'An exact phrase.' }
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.endsWith('/lookup')) return Response.json(page())
    const body = JSON.parse(init!.body as string)
    const matches = body.source === 'fleurs' && body.hasAudio === 'yes' ? [filtered] : Array.from({ length: 20 }, (_, i) => ({ ...entry, id: `tatoeba:${i}`, sourceAudio: [], targetAudio: [] }))
    return Response.json({ results: [{ text: 'An exact phrase.', state: 'found', matches, total: matches.length === 1 ? 1 : 23, more: matches.length !== 1 }] })
  })
  vi.stubGlobal('fetch', fetch)
  await render()
  select('Dataset', 'fleurs'); await flush()
  select('Recordings', 'yes'); await flush()
  typeQuery('An exact phrase.')
  act(() => button('Look up exact source text').click()); await flush()
  expect(container.querySelector('article')!.textContent).toContain('An exact phrase.')
  expect(container.textContent).toContain('Showing 1 matching pairs of 1')
  expect(JSON.parse(fetch.mock.calls.find(([url]) => url.endsWith('/lookup'))![1]!.body as string)).toMatchObject({ source: 'fleurs', hasAudio: 'yes' })
})

it('pauses the playing recording when filters replace its results', async () => {
  mockFetch(() => Response.json(page()))
  await render()
  const audio = container.querySelector('audio')!
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {})
  act(() => audio.dispatchEvent(new Event('play')))
  select('Dataset', 'fleurs'); await flush()
  expect(pause).toHaveBeenCalledOnce()
})

it('pauses the playing recording when leaving the library', async () => {
  mockFetch(() => Response.json(page()))
  await render()
  const audio = container.querySelector('audio')!
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {})
  act(() => audio.dispatchEvent(new Event('play')))
  act(() => root.render(<p>Another page</p>))
  expect(pause).toHaveBeenCalledOnce()
})

it('does not expose an exact phrase in a URL when choosing Any language exits exact mode', async () => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/lookup')
    ? Response.json({ results: [{ text: 'Private phrase.', state: 'missing', matches: [], total: 0, more: false }] })
    : Response.json(page()))
  vi.stubGlobal('fetch', fetch)
  await render()
  typeQuery('Private phrase.')
  act(() => button('Look up exact source text').click()); await flush()
  select('Target language', ''); await flush()
  expect(fetch.mock.calls.filter(([url]) => !url.endsWith('/lookup')).every(([url]) => !new URL(url).searchParams.get('q'))).toBe(true)
  expect(button('Look up exact source text').disabled).toBe(true)
  expect(container.querySelector<HTMLInputElement>('input')!.value).toBe('Private phrase.')
})

it('ignores an exact lookup response arriving after new filters have loaded', async () => {
  let resolveOld!: (response: Response) => void
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.endsWith('/lookup')) return Response.json(page())
    const body = JSON.parse(init!.body as string)
    return body.hasAudio === 'yes'
      ? Response.json({ results: [{ text: entry.sourceText, state: 'missing', matches: [], total: 0, more: false }] })
      : new Promise<Response>(resolve => { resolveOld = resolve })
  })
  vi.stubGlobal('fetch', fetch)
  await render()
  typeQuery(entry.sourceText)
  act(() => button('Look up exact source text').click()); await flush()
  select('Recordings', 'yes'); await flush()
  await act(async () => resolveOld(Response.json({ results: [{ text: entry.sourceText, state: 'found', matches: [entry], total: 1, more: false }] }))); await flush()
  expect(container.querySelector('article')).toBeNull()
  expect(container.textContent).toContain('No imported translations match this exact source text and these filters')
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('does not start a stale lookup after its metadata request was superseded', async () => {
  let resolveMetadata!: (response: Response) => void
  const fetch = vi.fn(async (url: string) => {
    const parsed = new URL(url)
    return parsed.searchParams.get('limit') === '1'
      ? new Promise<Response>(resolve => { resolveMetadata = resolve })
      : Response.json(page())
  })
  vi.stubGlobal('fetch', fetch)
  await render()
  typeQuery(entry.sourceText)
  act(() => button('Look up exact source text').click()); await flush()
  act(() => button('Search').click()); await flush()
  await act(async () => resolveMetadata(Response.json(page()))); await flush()
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/lookup'))).toBe(false)
  expect(container.textContent).not.toContain('Exact source lookup:')
  expect(container.querySelector('article')).not.toBeNull()
})

it('keeps playback during paging and pauses it when a newly loaded recording plays', async () => {
  mockFetch(url => Response.json(url.searchParams.has('cursor') ? page([{ ...entry, id: 'next' }]) : page([entry], 'next')))
  await render()
  const first = container.querySelector('audio')!
  const pause = vi.spyOn(first, 'pause').mockImplementation(() => {})
  act(() => first.dispatchEvent(new Event('play')))
  act(() => button('Load more translations').click()); await flush()
  expect(pause).not.toHaveBeenCalled()
  const next = container.querySelectorAll('audio')[2]
  act(() => next.dispatchEvent(new Event('play')))
  expect(pause).toHaveBeenCalledOnce()
})

it('retries a failed exact lookup without URL text exposure or duplicate results', async () => {
  let fail = true
  const fetch = vi.fn(async (url: string) => !url.endsWith('/lookup') ? Response.json(page()) : fail
    ? new Response('', { status: 503 })
    : Response.json({ results: [{ text: entry.sourceText, state: 'found', matches: [entry], total: 1, more: false }] }))
  vi.stubGlobal('fetch', fetch)
  await render()
  typeQuery(entry.sourceText)
  act(() => button('Look up exact source text').click()); await flush()
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
  expect(container.textContent).not.toContain('Missing:')
  fail = false
  act(() => button('Try again').click()); await flush()
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.querySelectorAll('article')).toHaveLength(1)
  expect(fetch.mock.calls.filter(([url]) => !url.endsWith('/lookup')).every(([url]) => !new URL(url).searchParams.get('q'))).toBe(true)
})
