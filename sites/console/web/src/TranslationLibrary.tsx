import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { API_URL } from './builder/lib/api'

type Attribution = { author: string | null; license: string; url: string | null; licenseUrl?: string | null }
type Recording = { id: string | number; url: string; speaker: string | null; license: string; attributionUrl: string | null; licenseUrl?: string | null; source?: 'tatoeba' | 'commons' | 'fleurs' }
type Entry = {
  id: string; source: 'tatoeba' | 'fleurs'; sourceText: string; targetText: string
  sourceLang: string; targetLang: string; sourceScript?: string | null; targetScript?: string | null
  sourceId: string | number; targetId: string | number; sourceUrl: string; targetUrl: string
  sourceAttribution: Attribution; targetAttribution: Attribution
  sourceAudio: Recording[]; targetAudio: Recording[]; review: 'unreviewed'; importedAt: string | number
}
type Page = {
  importedAt?: number; items: Entry[]; nextCursor: string | null; matchingTotal?: number; exactMissing?: boolean; exactMore?: boolean
  counts: { total: number; audioPairs: number; sourceAudio: number; targetAudio: number }
  languages: { code: string; name: string }[]; sources: { id: string; name: string; count: number }[]
}
const control = 'min-h-[44px] max-w-full disabled:cursor-not-allowed disabled:opacity-50 rounded-lg border border-line bg-panel px-3 py-2 text-sm text-ink'
const creditLink = 'text-accent hover:underline'

/** Imported, public text and human recordings. This browser never queues generation. */
export function TranslationLibrary() {
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState({ q: '', sourceLang: 'eng', targetLang: 'cmn', hasAudio: 'all', source: 'all', match: 'substring' })
  const [cursor, setCursor] = useState<string | null>(null)
  const [page, setPage] = useState<Page | null>(null)
  const [languages, setLanguages] = useState<Page['languages']>([])
  const [sources, setSources] = useState<Page['sources']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const playing = useRef<HTMLAudioElement | null>(null)

  // Native media can keep playing after its controls are removed from the DOM.
  // Stop it when replacing the result set or leaving the library, but not paging.
  useEffect(() => () => {
    playing.current?.pause()
    playing.current = null
  }, [filters])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const { match, q, ...browseFilters } = filters
    // Exact lookup text belongs only in the POST body, never in cacheable URLs.
    const params = new URLSearchParams({ ...browseFilters, limit: match === 'exact' ? '1' : '50' })
    if (match !== 'exact' && q) params.set('q', q)
    if (cursor) params.set('cursor', cursor)
    setLoading(true)
    setError('')
    if (!cursor) setPage(null)
    fetch(`${API_URL}/v1/translations?${params}`, { signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const catalog = await res.json() as Page
        if (match !== 'exact' || !active) return catalog
        const response = await fetch(`${API_URL}/v1/translations/lookup`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ texts: [q], ...browseFilters }),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const lookup = await response.json() as { results: { text: string; state: 'found' | 'missing'; matches: Entry[]; total?: number; more?: boolean }[] }
        const result = lookup.results[0]
        // The server applies all filters before counting and capping alternatives.
        const items = result.matches
        return {
          ...catalog, items, nextCursor: null,
          matchingTotal: result.total ?? items.length,
          exactMissing: result.state === 'missing', exactMore: result.more,
        }
      })
      .then(next => {
        if (!active) return
        setLanguages(next.languages)
        setSources(next.sources)
        setPage(old => {
          // Cursor retries and overlapping pages must not duplicate entries.
          const items = cursor && old ? [...new Map([...old.items, ...next.items].map(item => [item.id, item])).values()] : next.items
          return { ...next, items }
        })
      })
      .catch(() => { if (active) setError("Couldn't load translations. Please try again.") })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [filters, cursor, refresh])

  const change = (key: keyof typeof filters, value: string) => {
    setCursor(null)
    setFilters(old => {
      const next = { ...old, [key]: value }
      // A language may appear on either side, but never on both in a pair.
      if (value && key === 'sourceLang' && value === old.targetLang) next.targetLang = ''
      if (value && key === 'targetLang' && value === old.sourceLang) next.sourceLang = ''
      if (key === 'q') next.match = 'substring'
      if (!next.sourceLang || !next.targetLang) {
        // Changing filters must not silently turn private POST text into a URL search.
        if (next.match === 'exact') next.q = ''
        next.match = 'substring'
      }
      return next
    })
  }
  const submit = (event: FormEvent) => { event.preventDefault(); change('q', query.trim()) }
  const languageName = (code: string) => languages.find(language => language.code === code)?.name ?? code
  const languageOptions = (selected: string) => <>
    <option value="">Any language</option>
    {selected && !languages.some(language => language.code === selected) && <option value={selected}>{selected === 'eng' ? 'English' : selected === 'cmn' ? 'Mandarin Chinese' : selected}</option>}
    {languages.map(language => <option key={language.code} value={language.code}>{language.name} ({language.code})</option>)}
  </>
  const play = (element: HTMLAudioElement) => {
    if (playing.current && playing.current !== element) playing.current.pause()
    playing.current = element
  }
  const textSide = (item: Entry, side: 'source' | 'target') => {
    const text = side === 'source' ? item.sourceText : item.targetText
    const lang = side === 'source' ? item.sourceLang : item.targetLang
    const attribution = side === 'source' ? item.sourceAttribution : item.targetAttribution
    const url = side === 'source' ? item.sourceUrl : item.targetUrl
    const recordings = side === 'source' ? item.sourceAudio : item.targetAudio
    const label = side === 'source' ? 'Source' : 'Translation'
    return <section className="min-w-0 space-y-3" aria-label={`${label}: ${languageName(lang)}`}>
      <h3 className="text-sm font-semibold text-muted">{label} · {languageName(lang)}{(side === 'source' ? item.sourceScript : item.targetScript) && <> · {side === 'source' ? item.sourceScript : item.targetScript}</>}</h3>
      <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-lg text-ink">{text}</p>
      <p className="wrap-anywhere text-xs text-muted">
        Text: {attribution.author || 'Author not supplied'} · {attribution.licenseUrl ? <a className={creditLink} href={attribution.licenseUrl} target="_blank" rel="noopener noreferrer">{attribution.license}</a> : attribution.license}
        {' · '}<a className={creditLink} href={url} target="_blank" rel="noopener noreferrer">Original text</a>
        {attribution.url && attribution.url !== url && <> · <a className={creditLink} href={attribution.url} target="_blank" rel="noopener noreferrer">Text attribution</a></>}
      </p>
      {recordings.length ? recordings.map(recording => <div key={recording.id} className="space-y-2 rounded-lg border border-line p-3">
        <p className="wrap-anywhere text-xs text-muted">Human recording · {recording.speaker || 'Speaker not supplied'} · {recording.licenseUrl ? <a className={creditLink} href={recording.licenseUrl} target="_blank" rel="noopener noreferrer">{recording.license}</a> : recording.license}
          {recording.source && <> · {recording.source}</>}
          {recording.attributionUrl && <> · <a className={creditLink} href={recording.attributionUrl} target="_blank" rel="noopener noreferrer">Recording credit</a></>}
        </p>
        <audio className="w-full min-w-0" controls preload="none" src={new URL(recording.url, API_URL).href} aria-label={`Listen to ${label.toLowerCase()} in ${languageName(lang)} by ${recording.speaker || 'unknown speaker'}`} onPlay={event => play(event.currentTarget)} />
      </div>) : <p className="text-sm text-muted">No human recording imported for this text.</p>}
    </section>
  }

  return <div className="space-y-6">
    <div>
      <h1 className="display-font text-2xl font-bold text-ink">Translations</h1>
      <p className="mt-2 max-w-2xl text-sm text-muted">Browse imported public translations, with human recordings where available. These imported recordings are separate from synthetic speech in the Audio library. No sign-in required.</p>
    </div>
    {page && typeof page.importedAt === 'number' && page.importedAt > 0 && <p className="text-xs text-muted">Snapshot imported {new Date(page.importedAt).toLocaleDateString()}.</p>}
    {page && <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Imported catalog totals">
      {([['total', 'Imported text pairs'], ['audioPairs', 'Pairs with audio on both sides'], ['sourceAudio', 'Pairs with source audio'], ['targetAudio', 'Pairs with target audio']] as const).map(([key, label]) => <div key={key} className="rounded-xl border border-line bg-panel p-4">
        <dt className="text-sm text-muted">{label}</dt><dd className="mt-1 text-2xl font-bold text-ink">{page.counts[key].toLocaleString()}</dd>
      </div>)}
    </dl>}
    <p className="text-sm text-muted">Totals cover all imported original pairs, independent of filters and display direction. Imported pairs have not been reviewed by FreeAppStore. Check each text and recording’s license and source credit before reuse.</p>
    <form aria-label="Filter translations" onSubmit={submit} className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="min-w-0 text-sm font-medium sm:col-span-2">Search either text
        <input type="search" aria-label="Search either text" className={`${control} mt-1 block w-full`} value={query} onChange={event => setQuery(event.target.value)} placeholder="Find words or a phrase…" maxLength={500} />
      </label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button className={control} type="submit">Search</button>
        <button className={control} type="button" disabled={!query.trim() || !filters.sourceLang || !filters.targetLang} onClick={() => { setCursor(null); setFilters(old => ({ ...old, q: query.trim(), match: 'exact' })) }}>Look up exact source text</button>
      </div>
      <label className="min-w-0 text-sm font-medium">Source language
        <select aria-label="Source language" className={`${control} mt-1 block w-full`} value={filters.sourceLang} onChange={event => change('sourceLang', event.target.value)}>{languageOptions(filters.sourceLang)}</select>
      </label>
      <label className="min-w-0 text-sm font-medium">Target language
        <select aria-label="Target language" className={`${control} mt-1 block w-full`} value={filters.targetLang} onChange={event => change('targetLang', event.target.value)}>{languageOptions(filters.targetLang)}</select>
      </label>
      <button className={control} type="button" onClick={() => { setCursor(null); setFilters(old => ({ ...old, sourceLang: old.targetLang, targetLang: old.sourceLang })) }}>Swap languages</button>
      <label className="min-w-0 text-sm font-medium">Recordings
        <select aria-label="Recordings" className={`${control} mt-1 block w-full`} value={filters.hasAudio} onChange={event => change('hasAudio', event.target.value)}><option value="all">With or without audio</option><option value="yes">With human audio</option></select>
      </label>
      <label className="min-w-0 text-sm font-medium">Dataset
        <select aria-label="Dataset" className={`${control} mt-1 block w-full`} value={filters.source} onChange={event => change('source', event.target.value)}>
          <option value="all">All datasets</option>
          {sources.map(source => <option key={source.id} value={source.id}>{source.name} · {source.count.toLocaleString()}</option>)}
        </select>
      </label>
    </form>
    <p className="text-sm text-muted">Search matches part of either text. Exact lookup checks the complete source text, including case and punctuation, and needs both languages selected. Missing phrases are not translated automatically.</p>
    {error && <div role="alert" className="rounded-xl border border-line bg-panel p-4"><p>{error}</p><button type="button" className={`${control} mt-3`} onClick={() => setRefresh(value => value + 1)}>Try again</button></div>}
    {loading && <p role="status" className="text-sm text-muted">Loading translations…</p>}
    {page && <section aria-label="Translation pairs" className="space-y-4" aria-busy={loading}>
      {!page.items.length && !loading && !error && <div className="rounded-xl border border-line bg-panel p-6"><h2 className="font-semibold">{page.exactMissing ? (filters.source !== 'all' || filters.hasAudio !== 'all' ? 'No imported translations match this exact source text and these filters.' : 'Missing: no imported translation for this exact source text.') : 'No imported translations match these filters.'}</h2><p className="mt-2 text-sm text-muted">Try another phrase, dataset or language. This library does not generate missing translations or audio.</p></div>}
      {filters.match === 'exact' && <p className="text-sm text-muted">Exact source lookup: <span dir="auto" className="wrap-anywhere">{filters.q}</span></p>}
      {page.exactMore && <p role="status" className="rounded-xl border border-line bg-panel p-4 text-sm text-muted">More exact matches exist. Exact lookup returns at most 20 pairs after applying the selected filters. Use Search to browse and page through all matching text pairs.</p>}
      {page.items.map(item => <article key={item.id} className="min-w-0 rounded-xl border border-line bg-panel p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted"><span>{item.source === 'tatoeba' ? 'Tatoeba' : 'FLEURS'} · Imported text pair</span><span>Not yet reviewed</span></div>
        <div className="grid min-w-0 gap-6 md:grid-cols-2">{textSide(item, 'source')}{textSide(item, 'target')}</div>
      </article>)}
      {!!page.items.length && <p className="text-sm text-muted">Showing {page.items.length.toLocaleString()} matching pairs{page.matchingTotal !== undefined ? ` of ${page.matchingTotal.toLocaleString()}` : ''}{page.nextCursor ? ' · more available' : ''}.</p>}
      {page.nextCursor && !error && <button type="button" className={control} disabled={loading} onClick={() => setCursor(page.nextCursor)}>Load more translations</button>}
    </section>}
    <p className="text-sm text-muted">Building an app? <a className={creditLink} href="https://docs.freeappstore.online/public-translations/" target="_blank" rel="noopener noreferrer">Read the API and reuse guide</a> for exact lookup, source credits and imported coverage.</p>
  </div>
}
