// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuthContext } from './useAuth'
import { type Agent, useAgent } from './useAgent'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
let agent: Agent
const user = { id: 'u1', login: 'creator', avatarUrl: null }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })

function Probe() {
  agent = useAgent()
  return null
}

function deferred() {
  let resolve!: (r: Response) => void
  const promise = new Promise<Response>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  localStorage.setItem('fas:session', JSON.stringify({ token: 't', user }))
  localStorage.setItem('fas_current_project', 'A')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function mount(route: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/v1/agent/sessions?limit=')) {
      return json({ sessions: [
        { id: 'A', name: 'Alpha', deployed: false, createdAt: 1, updatedAt: 2 },
        { id: 'B', name: 'Beta', deployed: false, createdAt: 1, updatedAt: 1 },
      ] })
    }
    return route(url, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  await act(async () => root.render(
    <AuthContext.Provider value={{ user, loading: false, signIn: () => {}, signOut: () => {} }}>
      <Probe />
    </AuthContext.Provider>,
  ))
  await flush()
  return fetchMock
}

const history = (text: string) => json({ messages: [{ role: 'user', content: text }, { role: 'assistant', content: `re: ${text}` }] })

it("drops a slow history response for the project the user already left (#755)", async () => {
  const slowA = deferred()
  const fetchMock = await mount((url) => {
    if (url.endsWith('/session/A/history')) return slowA.promise
    if (url.endsWith('/session/B/history')) return history('build B')
    return json({})
  })
  act(() => agent.switchProject('B'))
  await flush()
  expect(agent.messages.map((m) => m.content)).toContain('build B')

  slowA.resolve(history('build A'))
  await flush()
  expect(agent.messages.map((m) => m.content)).toContain('build B')
  expect(agent.messages.map((m) => m.content)).not.toContain('build A')
  expect(fetchMock.mock.calls.some(([u, i]) => String(u).includes('/sessions/B/messages') && i?.method === 'PUT')).toBe(false)
})

it('reports a history error when the evicted DO is empty and the D1 copy fails (#755)', async () => {
  await mount((url) => {
    if (url.endsWith('/session/A/history')) return json({ messages: [] })
    if (url.endsWith('/v1/agent/sessions/A')) return json({ error: 'boom' }, 500)
    return json({})
  })
  expect(agent.historyError).toBe(true)
})

const config = { provider: 'anthropic', model: 'test', apiKey: '', temperature: 0.7, maxTokens: 1000 }
const sse = (events: Array<{ type: string; data: unknown }>) => new Response(events.map((event) => `data: ${JSON.stringify({ type: event.type, data: typeof event.data === 'string' ? event.data : JSON.stringify(event.data) })}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })

it('shows named file outcomes once even when stream events replay out of order', async () => {
  const call = { id: 'w1', name: 'write_file', turnId: 'turn-1', input: { path: 'web/src/App.tsx', content: 'PRIVATE BODY' } }
  await mount((url) => url.endsWith('/chat') ? sse([
    { type: 'tool_progress', data: { ...call, phase: 'preparing' } },
    { type: 'tool_call', data: { ...call, phase: 'queued' } },
    { type: 'tool_result', data: { id: 'w1', tool: 'write_file', isError: false, turnId: 'turn-1' } },
    { type: 'tool_call', data: call },
    { type: 'text', data: 'Updated the app.' },
  ]) : url.endsWith('/history') ? history('before') : json({}))
  await act(async () => agent.sendMessage('Update it', config))
  const tools = agent.messages.filter((message) => message.role === 'tool')
  expect(tools.map((message) => message.content)).toEqual(['Wrote web/src/App.tsx'])
  expect(JSON.stringify(tools)).not.toContain('PRIVATE BODY')
})

it.each(['live', 'error'])('preserves terminal %s deployment status when tool_result follows it', async (phase) => {
  const status = phase === 'live' ? { phase, appUrl: 'https://timer.freeappstore.online' } : { phase, error: 'Build failed' }
  await mount((url) => url.endsWith('/chat') ? sse([
    { type: 'tool_call', data: { id: 'd1', name: 'deploy', input: { id: 'timer' }, turnId: 'turn-1' } },
    { type: 'deploy_status', data: status },
    { type: 'tool_result', data: { id: 'd1', tool: 'deploy', isError: phase === 'error', turnId: 'turn-1' } },
    { type: 'text', data: 'Checked the deployment.' },
  ]) : url.endsWith('/history') ? history('before') : json({}))
  await act(async () => agent.sendMessage('Publish it', config))
  expect(agent.deployState).toEqual(status)
})

it('restores file-specific results from the rich D1 fallback without source bodies', async () => {
  await mount((url) => {
    if (url.endsWith('/history')) return json({ messages: [] })
    if (url.endsWith('/v1/agent/sessions/A')) return json({ session: { messages: [
      { role: 'assistant', turnId: 'old-turn', toolCalls: [{ id: 'r1', name: 'read_file', input: { path: 'web/src/App.tsx', secret: 'key-marker' } }] },
      { role: 'tool_result', turnId: 'old-turn', toolResults: [{ id: 'r1', isError: false, content: 'source-body-marker' }] },
    ] } })
    return json({})
  })
  expect(agent.messages.map((message) => message.content)).toEqual(['Read web/src/App.tsx'])
  expect(JSON.stringify(agent.messages)).not.toMatch(/key-marker|source-body-marker/)
})
