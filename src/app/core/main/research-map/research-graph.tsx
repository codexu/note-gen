'use client'

// Fork（almanac ALMNC-96.4）：版面 A 的圖形區（標題、圖、說明）。只靠 data 和 store，換版面時整塊搬走即可。
// 圖形不是唯一入口：選取、展開收合與所有動作在文字大綱和右側面板都做得到。
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchMapData } from '@/lib/research-map/load'
import { cn } from '@/lib/utils'
import { ResearchGraphCanvas } from './research-graph-canvas'
import { NOTICE } from './research-ui'

export function ResearchGraph({ data, className }: { data: ResearchMapData, className?: string }) {
  const t = useTranslations('researchMap.graph')
  return (
    <section aria-label={t('title')} className={cn('flex min-w-0 flex-col gap-2', className)}>
      <SectionLabel as="h2" underline>{t('title')}</SectionLabel>
      <ResearchGraphCanvas data={data} />
      <p className={NOTICE}>{t('caption')}</p>
    </section>
  )
}
