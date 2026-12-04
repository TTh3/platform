import { useCallback, useEffect, useRef, useState } from 'react'
import { authHeaders } from './builder/lib/api'

interface LogEvent {
  id: number
  appId: string | null
  jobId: string
  key: string | null
  at: number
  kind: string
  problem: boolean
  message: string | null
  contributor: string | null
  detail: Record<string, unknown> | null
}

const labels: Record<string, string> = {
  claimed: 'Claimed',
  lease_renewed: 'Lease renewed',
  lease_released: 'Lease released',
  lease_expired: 'Lease expired without a completion report',
  uploaded: 'Upload received',
  verification_started: 'Verification started',
  verification: 'Verification',
  verification_retry: 'Verification will retry',
  runner_report: 'Runner report',
}

export function GenerationLog({ url, token, allApps = false }: {
  url: string
  token: string | null
  allApps?: boolean
}) {
  const [events, setEvents] = useState<LogEvent[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [problems, setProblems] = useState(false)
  const [jobInput, setJobInput] = useState('')
  const [job, setJob] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  const load = useCallback(async (before: string | null) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError('')
    if (!before) {
      setEvents([])
      setCursor(null)
    }
    const params = new URLSearchParams()
    if (before) params.set('before', before)
    if (problems) params.set('problems', '1')
    if (job) params.set('job', job)
    try {
      const res = await fetch(`${url}?${params}`, {
        headers: authHeaders(token),
        signal: controller.signal,
      })
      if (!res.ok) throw new Error(`Couldn't load generation logs (HTTP ${res.status}).`)
      const page = await res.json() as { events: LogEvent[]; nextCursor: string | null }
      if (controller.signal.aborted) return
      setEvents(rows => before ? [...rows, ...page.events] : page.events)
      setCursor(page.nextCursor)
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : "Couldn't load generation logs.")
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [url, token, problems, job])

  useEffect(() => {
    void load(null)
    return () => request.current?.abort()
  }, [load])

  return (
    <section aria-label="Generation log" className="space-y-3 rounded-xl border border-line bg-paper p-4">
      <form className="flex flex-wrap items-center gap-3" onSubmit={event => {
        event.preventDefault()
        const next = jobInput.trim()
        if (next === job) void load(null)
        else setJob(next)
      }}>
        <label className="text-sm text-ink">
          Job key or ID
          <input className="ml-2 rounded-lg border border-line bg-panel p-2" value={jobInput}
            onChange={event => setJobInput(event.target.value)} maxLength={200} />
        </label>
        <button type="submit" className="min-h-[44px] px-2 text-sm font-semibold text-accent">Search</button>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={problems} onChange={event => setProblems(event.target.checked)} />
          Errors and interruptions
        </label>
        <button type="button" onClick={() => void load(null)} disabled={loading}
          className="min-h-[44px] px-2 text-sm font-semibold text-accent disabled:opacity-50">Refresh</button>
      </form>
      <p className="text-xs text-muted">Kept for 14 days. Lease expiry can also mean a device went offline or the app closed.</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {loading && <p role="status" className="text-sm text-muted">Loading generation logs…</p>}
      {!loading && !error && !events.length && <p className="text-sm text-muted">No matching activity.</p>}
      <ul className="divide-y divide-line">
        {events.map(row => (
          <li key={row.id} className="py-2">
            <details>
              <summary className="cursor-pointer break-words text-sm text-ink">
                <span className={row.problem ? 'font-semibold text-danger' : 'font-semibold'}>{labels[row.kind] ?? row.kind}</span>
                {row.message && <span> · {row.message}</span>}
                {typeof row.detail?.error === 'string' && <span> · {row.detail.error}</span>}
                {typeof row.detail?.reason === 'string' && <span> · {row.detail.reason}</span>}
                <span className="mt-1 block text-xs text-muted">
                  {[allApps ? row.appId ?? 'Shared speech' : row.appId === null ? 'Shared speech' : null,
                    row.key ?? row.jobId, row.contributor, new Date(row.at).toLocaleString()].filter(Boolean).join(' · ')}
                </span>
              </summary>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-panel p-2 text-xs text-ink">{JSON.stringify({
                jobId: row.jobId,
                ...(row.detail ?? {}),
              }, null, 2)}</pre>
            </details>
          </li>
        ))}
      </ul>
      {cursor && <button type="button" onClick={() => void load(cursor)} disabled={loading}
        className="min-h-[44px] px-2 text-sm font-semibold text-accent disabled:opacity-50">Load older events</button>}
    </section>
  )
}
