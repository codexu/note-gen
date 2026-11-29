'use client'

// Fork（almanac ALMNC-96.3）：graph.problems 的文字清單，和大綱吃同一份 graph。
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchGraph } from '@/lib/research-map/types'

export function ResearchProblems({ graph }: { graph: ResearchGraph }) {
  const t = useTranslations('researchMap.problems')
  if (graph.problems.length === 0) return null
  // missing-note 的 id 是連結寫法（沒有節點），其他是節點 id，顯示節點標題。
  const titles = new Map(graph.nodes.map(node => [node.instanceId, node.title]))
  return (
    <section className="flex flex-col gap-2">
      <SectionLabel as="h2" underline>{t('title')}</SectionLabel>
      <ul aria-label={t('title')} className="flex flex-col gap-1.5 px-2 text-ui-compact leading-5 text-ink">
        {graph.problems.map((problem, index) => (
          <li key={`${problem.reason}:${problem.id}:${index}`} className="[overflow-wrap:anywhere]">
            {t(problem.reason, { name: titles.get(problem.id) ?? problem.id })}
          </li>
        ))}
      </ul>
    </section>
  )
}
