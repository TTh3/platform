// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { generationSettings, saveGenerationSettings, resourceHold, watchGenerationResources, DEFAULT_GENERATION_SETTINGS } from './generationSettings'

beforeEach(() => { localStorage.clear() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
it('defaults conservatively and retains only valid local preferences', () => {
  expect(generationSettings()).toEqual(DEFAULT_GENERATION_SETTINGS)
  saveGenerationSettings({ intensity: 'balanced', pauseOnActivity: false, idleOnly: true, keepAwake: false })
  expect(generationSettings()).toMatchObject({ intensity: 'balanced', idleOnly: true })
  localStorage.setItem('fas:generate-resources', '{"intensity":"constructor","pauseOnActivity":"false"}')
  expect(generationSettings()).toEqual(DEFAULT_GENERATION_SETTINGS)
})
it('distinguishes page activity from strict computer idle and fails closed without detection', () => {
  const input = { now: 100_000, lastActivity: 90_000, focused: true, idle: 'idle' as const }
  expect(resourceHold(DEFAULT_GENERATION_SETTINGS, input)).toContain('use this page')
  expect(resourceHold(DEFAULT_GENERATION_SETTINGS, { ...input, focused: false })).toBeNull()
  expect(resourceHold(DEFAULT_GENERATION_SETTINGS, { ...input, lastActivity: 1 })).toBeNull()
  const strict = { ...DEFAULT_GENERATION_SETTINGS, idleOnly: true }
  expect(resourceHold(strict, { ...input, focused: false, idle: 'active' })).toContain('use this computer')
  expect(resourceHold(strict, { ...input, focused: false, idle: 'unavailable' })).toContain('unavailable')
})
it('holds claims before any work, requests no permission on start, and cleans up on Stop', async () => {
  vi.useFakeTimers()
  const requestPermission = vi.fn(async () => 'granted')
  class Detector extends EventTarget { static requestPermission = requestPermission; userState = 'active'; screenState = 'unlocked'; async start() {} }
  vi.stubGlobal('IdleDetector', Detector)
  const controller = new AbortController()
  const changed = vi.fn()
  const resources = await watchGenerationResources({ ...DEFAULT_GENERATION_SETTINGS, idleOnly: true }, controller.signal, changed)
  const ready = vi.fn()
  const waiting = resources.ready().then(ready)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ready).not.toHaveBeenCalled()
  expect(requestPermission).not.toHaveBeenCalled()
  controller.abort()
  await waiting
  expect(ready).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  resources.stop()
})
