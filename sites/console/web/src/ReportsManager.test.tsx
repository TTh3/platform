// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReportsManager } from './ReportsManager'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
const getToken = () => 'token'
const api = 'https://api.freeappstore.online/v1/apps/demo'

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

const item = (id: string, reporter: string, note: string | null = null) =>
  ({ id, reason: 'wrong', note, reporter, createdAt: 0 })
const plain = {
  contentId: 'post/1', contentType: 'post', count: 1, reasons: { wrong: 1 }, latestAt: 0,
  generation: null, items: [item('r1', 'bob', 'garbled')],
}
const generated = {
  contentId: 'enchiridion/4', contentType: null, count: 2, reasons: { wrong: 2 }, latestAt: 0,
  generation: { jobId: 'j4' }, items: [item('r2', 'bob'), item('r3', 'carol')],
}

function serve(initial: unknown[]) {
  let open = initial
  const calls: { url: string; method: string; body?: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ url, method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) })
    if (method === 'PUT') open = []
    return new Response(JSON.stringify(method === 'GET' ? { reports: open } : { closed: 1 }))
  }))
  return calls
}

const mount = async () => {
  await act(async () => root.render(<ReportsManager appId="demo" getToken={getToken} />))
  await flush()
}

it('lists open reports by item with reporter logins and notes', async () => {
  serve([generated, plain])
  await mount()
  expect(container.textContent).toContain('Reports (2)')
  expect(container.textContent).toContain('enchiridion/4')
  expect(container.textContent).toContain('2 reports')
  expect(container.textContent).toContain('carol')
  expect(container.textContent).toContain('garbled')
})

it('dismisses an item and reloads', async () => {
  const calls = serve([plain])
  await mount()
  await act(async () => button('Dismiss')!.click())
  await flush()
  expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
    url: `${api}/reports/decision`,
    body: JSON.stringify({ contentId: 'post/1', status: 'dismissed' }),
  })
  expect(container.textContent).toContain('No open reports.')
})

it('offers reject and requeue only for generated assets, and runs the artifact withdrawal then resolves', async () => {
  const calls = serve([plain, generated])
  await mount()
  expect(document.querySelectorAll('button')).toHaveLength(2 * 2 + 1)
  await act(async () => button('Reject and requeue')!.click())
  await act(async () => button('Reject')!.click())
  await flush()
  expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url])).toEqual([
    ['DELETE', `${api}/generation/artifacts/j4`],
    ['PUT', `${api}/reports/decision`],
  ])
  expect(calls.find((c) => c.method === 'PUT')?.body).toBe(JSON.stringify({ contentId: 'enchiridion/4', status: 'resolved' }))
})
