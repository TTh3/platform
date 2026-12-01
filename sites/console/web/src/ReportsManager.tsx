import { useCallback, useEffect, useState } from 'react'
import { ConfirmDialog } from '@freeappstore/sdk/ui'
import { API_URL, authHeaders } from './builder/lib/api'

interface ReportItem {
  id: string
  reason: string
  note: string | null
  reporter: string | null
  createdAt: number
}

interface ReportGroup {
  contentId: string
  contentType: string | null
  count: number
  reasons: Record<string, number>
  latestAt: number
  generation: { jobId: string } | null
  items: ReportItem[]
}

const REASON_LABELS: Record<string, string> = {
  wrong: 'Wrong',
  poor_quality: 'Poor quality',
  offensive: 'Offensive',
  other: 'Other',
}

interface Props {
  appId: string
  getToken: () => string | null
}

/**
 * Open content reports for one app (#894), grouped by item. The owner resolves
 * or dismisses an item's reports. For a community-generated asset (#727) they
 * can also reject it: the same artifact withdrawal the Generation tab uses,
 * which reopens its job for other contributors, then the reports are resolved.
 */
export function ReportsManager({ appId, getToken }: Props) {
  const [groups, setGroups] = useState<ReportGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [rejecting, setRejecting] = useState<ReportGroup | null>(null)
  const base = `${API_URL}/v1/apps/${encodeURIComponent(appId)}`

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`${base}/reports`, { headers: authHeaders(getToken()) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setGroups(((await res.json()) as { reports: ReportGroup[] }).reports)
    } catch {
      setError("Couldn't load reports.")
    } finally {
      setLoading(false)
    }
  }, [base, getToken])

  useEffect(() => { load() }, [load])

  const decide = async (contentId: string, status: 'resolved' | 'dismissed') => {
    const res = await fetch(`${base}/reports/decision`, {
      method: 'PUT',
      headers: authHeaders(getToken()),
      body: JSON.stringify({ contentId, status }),
    }).catch(() => null)
    if (!res?.ok) {
      setError(`Couldn't ${status === 'resolved' ? 'resolve' : 'dismiss'} the reports.`)
      return false
    }
    await load()
    return true
  }

  const reject = async () => {
    const group = rejecting
    setRejecting(null)
    if (!group?.generation) return
    const res = await fetch(`${base}/generation/artifacts/${encodeURIComponent(group.generation.jobId)}`, {
      method: 'DELETE',
      headers: authHeaders(getToken()),
    }).catch(() => null)
    if (!res?.ok) {
      setError("Couldn't reject the asset.")
      return
    }
    await decide(group.contentId, 'resolved')
  }

  return (
    <div className="rounded-2xl border border-line bg-panel p-5">
      <h3 className="text-sm font-semibold text-muted uppercase tracking-wide mb-3">
        Reports{!loading && groups.length > 0 ? ` (${groups.length})` : ''}
      </h3>
      {error && <p className="text-sm text-danger mb-3">{error}</p>}
      {loading && <p className="text-sm text-muted">Loading...</p>}
      {!loading && groups.length === 0 && !error && <p className="text-sm text-muted">No open reports.</p>}
      <div className="space-y-3">
        {groups.map(g => (
          <div key={g.contentId} className="rounded-xl border border-line bg-paper p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-mono text-ink break-all">{g.contentId}</span>
              {g.contentType && <span className="text-xs text-muted">{g.contentType}</span>}
              <span className="rounded-full border border-line px-2 py-0.5 text-xs font-semibold text-accent">
                {g.count} {g.count === 1 ? 'report' : 'reports'}
              </span>
              {Object.entries(g.reasons).map(([reason, n]) => (
                <span key={reason} className="text-xs text-muted">{REASON_LABELS[reason] ?? reason} {n}</span>
              ))}
            </div>
            <ul className="mt-2 space-y-1 list-none p-0">
              {g.items.map(i => (
                <li key={i.id} className="text-xs text-muted">
                  <span className="font-semibold text-ink">{i.reporter ?? 'a deleted account'}</span>
                  {' · '}{REASON_LABELS[i.reason] ?? i.reason}
                  {' · '}{new Date(i.createdAt).toLocaleString()}
                  {i.note && <span className="block text-ink">{i.note}</span>}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2 mt-2">
              <button onClick={() => decide(g.contentId, 'resolved')} className="text-xs font-semibold text-accent hover:underline min-h-[36px] px-2">
                Resolve
              </button>
              <button onClick={() => decide(g.contentId, 'dismissed')} className="text-xs font-semibold text-muted hover:underline min-h-[36px] px-2">
                Dismiss
              </button>
              {g.generation && (
                <button onClick={() => setRejecting(g)} className="text-xs font-semibold text-danger hover:underline min-h-[36px] px-2">
                  Reject and requeue
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={rejecting !== null}
        variant="danger"
        onCancel={() => setRejecting(null)}
        onConfirm={reject}
        title="Reject and requeue?"
        confirmLabel="Reject"
        message={`The artifact for ${rejecting?.contentId ?? ''} is removed and its job reopens for other contributors. Its reports are resolved.`}
      />
    </div>
  )
}
