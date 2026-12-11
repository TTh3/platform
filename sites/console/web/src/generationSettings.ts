/** Resource preferences belong to this browser, independently of the account's app opt-ins. */
export type Intensity = 'gentle' | 'balanced' | 'full'
export interface GenerationSettings {
  intensity: Intensity
  pauseOnActivity: boolean
  idleOnly: boolean
  keepAwake: boolean
}
const KEY = 'fas:generate-resources'
export const DEFAULT_GENERATION_SETTINGS: GenerationSettings = {
  intensity: 'gentle', pauseOnActivity: true, idleOnly: false, keepAwake: false,
}
export const GENERATION_PROFILES = {
  gentle: { label: 'Gentle', threads: 1, restRatio: 9 },
  balanced: { label: 'Balanced', threads: 2, restRatio: 1 },
  full: { label: 'Full speed', threads: 4, restRatio: 0 },
} as const

export function generationSettings(): GenerationSettings {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return {
      intensity: ['gentle', 'balanced', 'full'].includes(value?.intensity) ? value.intensity : 'gentle',
      pauseOnActivity: typeof value?.pauseOnActivity === 'boolean' ? value.pauseOnActivity : true,
      idleOnly: value?.idleOnly === true,
      keepAwake: value?.keepAwake === true,
    }
  } catch { return { ...DEFAULT_GENERATION_SETTINGS } }
}
export function saveGenerationSettings(settings: GenerationSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(settings)) } catch {}
}

interface IdleMonitor extends EventTarget {
  userState: 'active' | 'idle' | null
  screenState: 'locked' | 'unlocked' | null
  start(options: { threshold: number; signal: AbortSignal }): Promise<void>
}
interface IdleConstructor {
  new(): IdleMonitor
  requestPermission(): Promise<'granted' | 'denied'>
}
const idleConstructor = () => (globalThis as typeof globalThis & { IdleDetector?: IdleConstructor }).IdleDetector
export const supportsComputerIdle = () => !!idleConstructor()
/** Called only by the user's Settings button; never requests permission on start or page load. */
export async function allowComputerIdle(): Promise<boolean> {
  return (await idleConstructor()?.requestPermission().catch(() => 'denied')) === 'granted'
}

export function resourceHold(settings: GenerationSettings, input: {
  focused: boolean; lastActivity: number; now: number; idle: 'active' | 'idle' | 'unavailable'
}): string | null {
  if (settings.idleOnly) {
    if (input.idle === 'unavailable') return 'Computer idle detection is unavailable. Allow it in Settings or turn off Only when this computer is idle.'
    if (input.idle === 'active') return 'Paused while you use this computer.'
  }
  if (settings.pauseOnActivity && input.focused && input.now - input.lastActivity < 60_000)
    return 'Paused while you use this page. Switch away or leave it untouched for one minute.'
  return null
}

/** Watches local conditions without claiming jobs while held. Stop removes every listener/timer. */
export async function watchGenerationResources(settings: GenerationSettings, signal: AbortSignal, changed: (hold: string | null) => void) {
  const idleController = new AbortController()
  let lastActivity = Date.now()
  let idle: 'active' | 'idle' | 'unavailable' = settings.idleOnly ? 'unavailable' : 'idle'
  let latest: string | null = null
  let initialized = false
  const update = () => {
    const next = resourceHold(settings, { focused: document.hasFocus(), lastActivity, now: Date.now(), idle })
    if (!initialized || latest !== next) {
      latest = next
      initialized = true
      changed(latest)
    }
  }
  const activity = () => { lastActivity = Date.now(); update() }
  const events = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const
  for (const event of events) window.addEventListener(event, activity, { passive: true })
  window.addEventListener('focus', activity)
  window.addEventListener('blur', update)
  document.addEventListener('visibilitychange', update)
  const timer = setInterval(update, 1000)
  const stop = () => {
    idleController.abort()
    clearInterval(timer)
    for (const event of events) window.removeEventListener(event, activity)
    window.removeEventListener('focus', activity)
    window.removeEventListener('blur', update)
    document.removeEventListener('visibilitychange', update)
  }
  signal.addEventListener('abort', stop, { once: true })
  if (settings.idleOnly) {
    const Detector = idleConstructor()
    if (Detector) {
      try {
      const detector = new Detector()
      const refresh = () => { idle = detector.userState === 'idle' || detector.screenState === 'locked' ? 'idle' : 'active'; update() }
      detector.addEventListener('change', refresh, { signal: idleController.signal })
      // start() uses a permission already granted from the explicit Settings button. It never prompts.
      await detector.start({ threshold: 60_000, signal: idleController.signal }); refresh()
      } catch { idle = 'unavailable' }
    }
  }
  update()
  return {
    stop: () => { stop(); signal.removeEventListener('abort', stop) },
    ready: async () => {
      update()
      while (latest && !signal.aborted) {
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timeout); signal.removeEventListener('abort', finish); resolve() }
          const timeout = setTimeout(finish, 1000)
          signal.addEventListener('abort', finish, { once: true })
        })
        update()
      }
    },
  }
}
