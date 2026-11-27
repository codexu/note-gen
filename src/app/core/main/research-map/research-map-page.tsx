'use client'

// Fork（almanac ALMNC-96.3）：研究圖頁面。
import { ChevronLeft } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { V3_BUTTON_SHAPE } from '@/components/v3/button-shape'
import { cn } from '@/lib/utils'
import { useResearchMapStore } from '@/stores/research-map'
import { PageHeader, PageSurface } from '../page-ui'

const BUTTON = cn(V3_BUTTON_SHAPE, 'inline-flex h-7 cursor-pointer items-center gap-1 border border-line px-2 text-ui-compact text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink')

export function ResearchMapPage() {
  const t = useTranslations('researchMap')
  const view = useResearchMapStore(state => state.view)
  const returnToDomain = useResearchMapStore(state => state.returnToDomain)
  const graph = view.status === 'ready' ? view.data.graph : null
  return (
    <PageSurface label={t('page.title')} onDismiss={returnToDomain} className="bg-bg text-ink">
      <PageHeader
        title={t('page.title')}
        subtitle={graph?.moc.name}
        onBack={returnToDomain}
        actions={(
          <button type="button" className={BUTTON} onClick={returnToDomain}>
            <ChevronLeft className="size-4" aria-hidden />{t('page.back')}
          </button>
        )}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {graph && (
          <ul>
            {graph.nodes.filter(node => node.kind === 'chapter').map(node => (
              <li key={node.instanceId}><button type="button">{node.title}</button></li>
            ))}
          </ul>
        )}
      </div>
    </PageSurface>
  )
}
