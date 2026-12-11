import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { API_URL } from './builder/lib/api'
import { BASE } from './SiteNav'

type State = 'all' | 'ready' | 'pending' | 'unavailable'
type Source = 'all' | 'shared' | 'app' | 'legacy'
type Clip = {
  id: string; clipId: string | null; text: string; textChars: number; profileId: string | null; createdAt: number;
  origin: 'shared' | 'app' | 'legacy'; appId: string | null; key: string | null;
  qualityWarning?: string; model: string | null; modelVersion: string | null; voice: string | null; language: string | null
} & (
  { state: 'missing' | 'pending' | 'unavailable' } |
  { state: 'ready'; url: string; durationMs: number | null; review: 'reviewed' | 'unreviewed' | 'needs_changes' }
)
interface Page {
  clips: Clip[]
  nextCursor: string | null
  counts: { total: number; ready: number; pending: number; unavailable: number }
  apps: { id: string; name: string; count: number }[]
  voices: string[]
}
const control = 'min-h-[44px] rounded-lg border border-line bg-panel px-3 py-2 text-sm text-ink'
const labels = { ready: 'Ready to play', pending: 'Awaiting generation', unavailable: 'Unavailable', missing: 'Missing' }

/** One index of public app recordings and shared speech, preserving their original URLs. */
export function AudioLibrary() {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [state, setState] = useState<State>('all')
  const [source, setSource] = useState<Source>('all')
  const [appId, setAppId] = useState('')
  const [apps, setApps] = useState<Page['apps']>([])
  const [voices, setVoices] = useState<string[]>([])
  const [voice, setVoice] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const audio = useRef<HTMLAudioElement | null>(null)
  const requestKey = JSON.stringify({ search, state, source, appId, voice, refresh })
  const previousKey = useRef(requestKey)

  useEffect(() => {
    const changed = previousKey.current !== requestKey
    previousKey.current = requestKey
    if (changed && cursor !== null) { setCursor(null); return }
    const controller = new AbortController()
    let active = true
    const params = new URLSearchParams({ state, source, limit: '50' })
    if (search) params.set('q', search)
    if (appId) params.set('appId', appId)
    if (voice) params.set('voice', voice)
    if (cursor) params.set('cursor', cursor)
    setLoading(true)
    setError('')
    // Hide earlier results while a new filter loads; append only for pagination.
    if (!cursor) setPage(null)
    fetch(`${API_URL}/v1/generation/library?${params}`, { signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return await res.json() as Page
      }).then(next => {
        if (active) {
          setApps(next.apps ?? [])
          setVoices(next.voices ?? [])
          setPage(old => ({ ...next, clips: cursor && old ? [...old.clips, ...next.clips] : next.clips }))
        }
      }, () => { if (active) setError("Couldn't load the audio library. Please try again.") })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [requestKey, cursor, search, state, source, appId, voice])

  const submit = (e: FormEvent) => { e.preventDefault(); setSearch(query.trim()) }
  const retry = () => { setCursor(null); setRefresh(n => n + 1) }
  return <div className="space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="display-font text-2xl font-bold text-ink">Audio library</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">Browse public audio generated for all FreeAppStore apps, alongside the shared speech catalog. Listen, search the text, or filter by app. For imported human recordings and bilingual text, open Translations.</p>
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
      <label className="min-w-0 basis-full text-sm font-medium sm:basis-64 sm:flex-1">Search phrases
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={500} aria-label="Search phrases" className={`${control} mt-1 block w-full`} placeholder="Search public text…" />
      </label>
      <button type="submit" className={control}>Search</button>
      <label className="text-sm font-medium">Status
        <select aria-label="Status" value={state} onChange={e => setState(e.target.value as State)} className={`${control} mt-1 block w-full`}>
          <option value="all">All statuses</option><option value="ready">Ready to play</option><option value="pending">Awaiting generation</option><option value="unavailable">Unavailable</option>
        </select>
      </label>
      <label className="text-sm font-medium">Collection
        <select aria-label="Collection" value={source} onChange={e => { setSource(e.target.value as Source); setAppId('') }} className={`${control} mt-1 block w-full`}>
          <option value="all">All public audio</option><option value="app">App recordings</option><option value="shared">Shared speech</option><option value="legacy">Earlier app audio</option>
        </select>
      </label>
      <label className="min-w-0 text-sm font-medium">App
        <select aria-label="App" value={appId} onChange={e => { setAppId(e.target.value); if (e.target.value && source === 'shared') setSource('all') }} className={`${control} mt-1 block w-full max-w-full`}>
          <option value="">All apps</option>
          {apps.map(app => <option key={app.id} value={app.id}>{app.name} · {app.count.toLocaleString()}</option>)}
        </select>
      </label>
      <label className="min-w-0 text-sm font-medium">Voice
        <select aria-label="Voice" value={voice} onChange={e => setVoice(e.target.value)} className={`${control} mt-1 block w-full max-w-full`}>
          <option value="">All voices</option>
          {voices.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
    </form>
    <p className="text-sm text-muted">Totals cover the whole library. App recordings play from their existing public files; app ownership, reviews and withdrawal still apply. Shared clips awaiting generation appear separately from ready recordings.</p>
    {error && <div role="alert" className="rounded-xl border border-line bg-panel p-4"><p>{error}</p><button className={`${control} mt-3`} type="button" onClick={retry}>Try again</button></div>}
    {loading && <p role="status" className="text-sm text-muted">Loading audio library…</p>}
    {page && !error && <section aria-label="Speech clips" className="space-y-3">
      {!page.clips.length && !loading && <p className="rounded-xl border border-line bg-panel p-6">No clips match these filters.</p>}
      {page.clips.map(clip => <article key={clip.id} className="min-w-0 rounded-xl border border-line bg-panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>{labels[clip.state]}</span>
          {clip.state === 'ready' && <span>{clip.review === 'reviewed' ? 'Reviewed' : clip.review === 'needs_changes' ? 'Needs changes' : 'Not yet reviewed'} {clip.durationMs !== null && <> · {(clip.durationMs / 1000).toFixed(1)} s</>}</span>}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {clip.appId
            ? <a href={`https://${clip.appId}.freeappstore.online`} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent hover:underline">{clip.appId}</a>
            : <span className="font-semibold text-accent">Shared speech</span>}
          {clip.origin === 'legacy' && <span className="text-xs text-muted">Earlier app audio</span>}
          {clip.key && <span className="wrap-anywhere text-xs text-muted">{clip.key}</span>}
        </div>
        <p className="my-3 whitespace-pre-wrap wrap-anywhere text-lg text-ink">{clip.text}{clip.textChars > clip.text.length ? '…' : ''}</p>
        <p className="wrap-anywhere text-xs text-muted">{[clip.language, clip.model, clip.modelVersion, clip.voice].filter(Boolean).join(' · ')}</p>
        {clip.qualityWarning && <p className="mt-2 text-sm text-warning">{clip.qualityWarning}</p>}
        {clip.state === 'ready' && <audio className="mt-3 w-full" controls preload="none" aria-label={`Listen to ${clip.key ?? clip.text}`} src={new URL(clip.url, API_URL).href} onPlay={e => {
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
      <p className="mt-2 text-muted">Shared phrases are reusable through the SDK. App recordings keep their source app’s provenance and existing audio URLs. App owners can request new public speech through their publishing workflow.</p>
      <div className="mt-3 flex flex-wrap gap-4">
        <a className="text-accent hover:underline" href="https://github.com/freeappstore-online/platform/blob/main/docs/community-generation.md">API and SDK guide</a>
        <a className="text-accent hover:underline" href={`${BASE}/generate`}>Contribute generation</a>
      </div>
    </div>
  </div>
}
