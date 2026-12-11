import { BASE, go } from './SiteNav'

/** Public library views keep their deep links and share a single primary entry. */
export function LibraryTabs({ active }: { active: 'audio' | 'translations' }) {
  return <nav aria-label="Library collections" className="mb-6 flex flex-wrap gap-2 border-b border-line pb-3">
    {([{ path: '/audio-library', label: 'Audio', id: 'audio' }, { path: '/translations', label: 'Translations', id: 'translations' }] as const).map(tab =>
      <a key={tab.id} href={BASE + tab.path} aria-current={active === tab.id ? 'page' : undefined}
        className={`inline-flex min-h-[44px] items-center rounded-lg px-4 py-2 text-sm font-semibold no-underline ${active === tab.id ? 'bg-(--accent-soft) text-accent' : 'text-muted hover:text-ink'}`}
        onClick={event => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); go(tab.path) }}>{tab.label}</a>)}
  </nav>
}
