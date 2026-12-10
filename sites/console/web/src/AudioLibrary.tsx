import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { API_URL } from './builder/lib/api'
import { BASE } from './SiteNav'

type State = 'all' | 'ready' | 'pending' | 'unavailable'
type Clip = { clipId: string; text: string; profileId: string; createdAt: number } & (
  { state: 'missing' | 'pending' | 'unavailable' } |
  { state: 'ready'; url: string; durationMs: number; review: 'reviewed' | 'unreviewed' }
)
interface Page {
  clips: Clip[]
  nextCursor: string | null
  counts: { total: number; ready: number; pending: number; unavailable: number }
}
interface Profile { id: string; language: string; voice: string }
const control = 'min-h-[44px] rounded-lg border border-line bg-panel px-3 py-2 text-sm text-ink'
const labels = { ready: 'Ready to play', pending: 'Awaiting generation', unavailable: 'Unavailable', missing: 'Missing' }

/** Public catalog; app-specific narration stays in each app's Generation screen. */
export function AudioLibrary() {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [state, setState] = useState<State>('all')
  const [profileId, setProfileId] = useState('')
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const audio = useRef<HTMLAudioElement | null>(null)
  const requestKey = JSON.stringify({ search, state, profileId, refresh })
  const previousKey = useRef(requestKey)

  useEffect(() => {
    const controller = new AbortController()
    fetch(`${API_URL}/v1/generation/speech/profiles`, { signal: controller.signal })
      .then(async res => res.ok ? (await res.json() as { profiles: Profile[] }).profiles : [])
      .then(setProfiles, () => {})
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const changed = previousKey.current !== requestKey
    previousKey.current = requestKey
    if (changed && cursor !== null) { setCursor(null); return }
    const controller = new AbortController()
    let active = true
    const params = new URLSearchParams({ state, limit: '50' })
    if (search) params.set('q', search)
    if (profileId) params.set('profileId', profileId)
    if (cursor) params.set('cursor', cursor)
    setLoading(true)
    setError('')
    // Hide earlier results while a new filter loads; append only for pagination.
    if (!cursor) setPage(null)
    fetch(`${API_URL}/v1/generation/speech?${params}`, { signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return await res.json() as Page
      }).then(next => {
        if (active) setPage(old => ({ ...next, clips: cursor && old ? [...old.clips, ...next.clips] : next.clips }))
      }, () => { if (active) setError("Couldn't load the audio library. Please try again.") })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [requestKey, cursor, search, state, profileId])

  const submit = (e: FormEvent) => { e.preventDefault(); setSearch(query.trim()) }
  const retry = () => { setCursor(null); setRefresh(n => n + 1) }
  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="display-font text-2xl font-bold text-ink">Audio library</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">Public speech shared across FreeAppStore apps. Find a phrase, check its generation status, and listen when it is ready.</p>
      </div>
      <button type="button" className={control} disabled={loading} onClick={retry}>Refresh library</button>
    </div>
    {page && <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Catalog totals">
      {([['total', 'Total clips'], ['ready', 'Ready to play'], ['pending', 'Awaiting generation'], ['unavailable', 'Unavailable']] as const).map(([key, label]) =>
        <div key={key} className="rounded-xl border border-line bg-panel p-4">
          <dt className="text-sm text-muted">{label}</dt><dd className="mt-1 text-2xl font-bold text-ink">{page.counts[key].toLocaleString()}</dd>
        </div>)}
    </dl>}
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3" aria-label="Filter audio library">
      <label className="min-w-0 flex-1 text-sm font-medium">Search phrases
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={500} className={`${control} mt-1 block w-full`} placeholder="Search public text…" />
      </label>
      <button type="submit" className={control}>Search</button>
      <label className="text-sm font-medium">Status
        <select value={state} onChange={e => setState(e.target.value as State)} className={`${control} mt-1 block w-full`}>
          <option value="all">All statuses</option><option value="ready">Ready to play</option><option value="pending">Awaiting generation</option><option value="unavailable">Unavailable</option>
        </select>
      </label>
      <label className="min-w-0 text-sm font-medium">Voice
        <select value={profileId} onChange={e => setProfileId(e.target.value)} className={`${control} mt-1 block w-full max-w-full`}>
          <option value="">All voices</option>
          {profiles.map(p => <option key={p.id} value={p.id}>{p.language} · {p.voice}</option>)}
        </select>
      </label>
    </form>
    <p className="text-sm text-muted">Totals cover the whole shared catalog. Generation runs on contributing devices, so queued clips may take time. App-specific narration is managed in each app’s Generation screen.</p>
    {error && <div role="alert" className="rounded-xl border border-line bg-panel p-4"><p>{error}</p><button className={`${control} mt-3`} type="button" onClick={retry}>Try again</button></div>}
    {loading && <p role="status" className="text-sm text-muted">Loading audio library…</p>}
    {page && !error && <section aria-label="Speech clips" className="space-y-3">
      {!page.clips.length && !loading && <p className="rounded-xl border border-line bg-panel p-6">No clips match these filters.</p>}
      {page.clips.map(clip => <article key={clip.clipId} className="min-w-0 rounded-xl border border-line bg-panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>{labels[clip.state]}</span>
          {clip.state === 'ready' && <span>{clip.review === 'reviewed' ? 'Reviewed' : 'Not yet reviewed'} · {(clip.durationMs / 1000).toFixed(1)} s</span>}
        </div>
        <p className="my-3 whitespace-pre-wrap wrap-anywhere text-lg text-ink">{clip.text}</p>
        <p className="wrap-anywhere text-xs text-muted">{profiles.find(p => p.id === clip.profileId)?.voice ?? clip.profileId}</p>
        {clip.state === 'ready' && <audio className="mt-3 w-full" controls preload="none" aria-label={`Listen to ${clip.text}`} src={new URL(clip.url, API_URL).href} onPlay={e => {
          if (audio.current && audio.current !== e.currentTarget) audio.current.pause()
          audio.current = e.currentTarget
        }} />}
        {clip.state === 'unavailable' && <p className="mt-2 text-sm text-muted">This clip needs catalog attention before audio can be available.</p>}
      </article>)}
      {page.clips.length > 0 && <p className="text-sm text-muted">Showing {page.clips.length} matching clips{page.nextCursor ? ' · more available' : ''}.</p>}
      {page.nextCursor && <button type="button" disabled={loading} onClick={() => setCursor(page.nextCursor)} className={control}>Load more clips</button>}
    </section>}
    <div className="rounded-xl border border-line bg-panel p-5 text-sm">
      <h2 className="font-semibold text-ink">Use audio in your app</h2>
      <p className="mt-2 text-muted">Look up existing public phrases with the SDK. App owners can request missing clips for public content through their app or publishing workflow.</p>
      <div className="mt-3 flex flex-wrap gap-4">
        <a className="text-accent hover:underline" href="https://github.com/freeappstore-online/platform/blob/main/docs/community-generation.md">API and SDK guide</a>
        <a className="text-accent hover:underline" href={`${BASE}/generate`}>Contribute generation</a>
      </div>
    </div>
  </div>
}
