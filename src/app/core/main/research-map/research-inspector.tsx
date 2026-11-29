'use client'

// Fork（almanac ALMNC-96.4）：右側面板的「選定節點」：標題、類型與可用動作。和圖形、大綱共用 store 的選取。
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchMapData } from '@/lib/research-map/load'
import { useResearchMapStore } from '@/stores/research-map'
import { ResearchNodeActions } from './research-node-actions'
import { NOTICE } from './research-ui'

export function ResearchInspector({ data, className }: { data: ResearchMapData, className?: string }) {
  const t = useTranslations('researchMap')
  const selectedId = useResearchMapStore(state => state.selectedId)
  const selected = data.graph.nodes.find(node => node.instanceId === selectedId)
  return (
    <section aria-label={t('inspector.title')} className={className}>
      <SectionLabel underline>{t('inspector.title')}</SectionLabel>
      {selected ? (
        <div className="flex flex-col gap-0.5">
          <p className={NOTICE}>{t(`kind.${selected.kind}`)}</p>
          <h2 className="text-ui-emphasis font-semibold leading-6 text-ink [overflow-wrap:anywhere]">{selected.title}</h2>
        </div>
      ) : <p className={NOTICE}>{t('inspector.empty')}</p>}
      <ResearchNodeActions data={data} />
    </section>
  )
}
