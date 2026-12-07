// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Landing } from './Landing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement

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

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
const labels = () => [...container.querySelectorAll('button')].map((b) => b.textContent?.trim())

async function render(fetchImpl: () => Promise<Response>, onSignIn = vi.fn()) {
  vi.stubGlobal('fetch', vi.fn(fetchImpl))
  await act(async () => root.render(<Landing onSignIn={onSignIn} />))
  await flush()
  return onSignIn
}

// #947: Apple shows only when the API reports it configured, and is not buried
it('offers Continue with Apple, ahead of GitHub, once the API reports Apple', async () => {
  const onSignIn = await render(async () => Response.json({ apple: true }))
  expect(labels()).toEqual(['Continue with Apple', 'Sign in with GitHub'])
  act(() => (container.querySelector('button') as HTMLButtonElement).click())
  expect(onSignIn).toHaveBeenCalledWith('apple')
})

it('shows only GitHub while Apple is not configured or the check fails', async () => {
  await render(async () => Response.json({ apple: false }))
  expect(labels()).toEqual(['Sign in with GitHub'])
  act(() => root.unmount())
  root = createRoot(container)
  await render(async () => {
    throw new Error('offline')
  })
  expect(labels()).toEqual(['Sign in with GitHub'])
})
