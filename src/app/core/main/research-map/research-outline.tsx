'use client'

// Fork（almanac ALMNC-96.3）：研究圖的文字大綱。和圖形吃同一份 ResearchGraph、共用 store 的選取，是不靠圖形的完整入口。
// 巢狀清單＋原生按鈕（Tab／Enter／空白鍵）；沒有做方向鍵導覽，所以不宣告 tree。
import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { openResearchNote } from '@/lib/research-map/open'
import type { ResearchGraph, ResearchNode, ResearchScope } from '@/lib/research-map/types'
import { cn } from '@/lib/utils'
import { useResearchMapStore } from '@/stores/research-map'

interface OutlineItem { node: ResearchNode, children: OutlineItem[] }

/**
 * 依 parentRef 排成樹。每個節點只排一次：從根走不到的（上層不存在、互相繞成一圈）另外放進 unplaced，
 * 有 visited 擋著，資料再壞也不會無限往下走。
 */
export function buildOutline(graph: ResearchGraph): { roots: OutlineItem[], unplaced: OutlineItem[] } {
  const childrenOf = new Map<string, ResearchNode[]>()
  for (const node of graph.nodes) {
    if (node.parentRef) childrenOf.set(node.parentRef, [...childrenOf.get(node.parentRef) ?? [], node])
  }
  const visited = new Set<string>()
  const take = (start: ResearchNode): OutlineItem => {
    const root: OutlineItem = { node: start, children: [] }
    visited.add(start.instanceId)
    const queue = [root]
    for (const item of queue) {
      for (const child of childrenOf.get(item.node.instanceId) ?? []) {
        if (visited.has(child.instanceId)) continue
        visited.add(child.instanceId)
        const next: OutlineItem = { node: child, children: [] }
        item.children.push(next)
        queue.push(next)
      }
    }
    return root
  }
  const roots = graph.nodes.filter(node => !node.parentRef).map(take)
  const unplaced: OutlineItem[] = []
  const ids = new Set(graph.nodes.map(node => node.instanceId))
  // 先放上層根本不存在的（子項目會跟著排在下面），剩下的就是繞圈的。
  for (const node of graph.nodes) if (!visited.has(node.instanceId) && !ids.has(node.parentRef ?? '')) unplaced.push(take(node))
  for (const node of graph.nodes) if (!visited.has(node.instanceId)) unplaced.push(take(node))
  return { roots, unplaced }
}

const ITEM = 'flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-(--r) px-2 py-1.5 text-left text-ui-compact leading-5 text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink aria-[current=true]:bg-hover'
const LINK = 'cursor-pointer rounded-(--r-kbd) text-ink underline underline-offset-2 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink'

type OpenFailure = 'not-found' | 'failed'

function OutlineEntry({ node, scope }: { node: ResearchNode, scope: ResearchScope }) {
  const t = useTranslations('researchMap')
  const selected = useResearchMapStore(state => state.selectedId === node.instanceId)
  const select = useResearchMapStore(state => state.select)
  const [failure, setFailure] = useState<OpenFailure | null>(null)

  const open = async (noteId: string) => {
    setFailure(null)
    const result = await openResearchNote(scope, noteId, undefined, () => useResearchMapStore.getState().visible)
    if (result === 'not-found' || result === 'failed') setFailure(result)
  }

  return (
    <>
      <button
        type="button"
        className={ITEM}
        aria-current={selected ? 'true' : undefined}
        onClick={() => {
          select(node.instanceId)
          if (node.noteId) void open(node.noteId)
        }}
      >
        <span className="shrink-0 rounded-(--r-kbd) bg-hover px-1.5 text-ui-numeric leading-5 text-muted-ink">{t(`kind.${node.kind}`)}</span>{' '}
        <span className="min-w-0 [overflow-wrap:anywhere]">{node.title}</span>
      </button>
      {failure && node.noteId && (
        <div role="alert" className="flex items-center gap-2 px-2 pb-1 text-ui-compact leading-5 text-muted-ink">
          <span>{t(`open.${failure}`)}</span>
          <button type="button" className={LINK} onClick={() => void open(node.noteId!)}>{t('retry')}</button>
        </div>
      )}
    </>
  )
}

function OutlineList({ items, scope, label, nested }: { items: OutlineItem[], scope: ResearchScope, label?: string, nested?: boolean }) {
  const t = useTranslations('researchMap.outline')
  return (
    <ul aria-label={label} className={cn('flex flex-col gap-0.5', nested && 'ml-3 border-l border-line-soft pl-2')}>
      {items.map(item => (
        <li key={item.node.instanceId}>
          <OutlineEntry node={item.node} scope={scope} />
          {item.children.length > 0 && <OutlineList items={item.children} scope={scope} label={t('children', { name: item.node.title })} nested />}
        </li>
      ))}
    </ul>
  )
}

export function ResearchOutline({ graph, scope }: { graph: ResearchGraph, scope: ResearchScope }) {
  const t = useTranslations('researchMap.outline')
  const { roots, unplaced } = useMemo(() => buildOutline(graph), [graph])
  return (
    <ul aria-label={t('label')} className="flex flex-col gap-3">
      <li>
        <OutlineList items={roots} scope={scope} />
      </li>
      {unplaced.length > 0 && (
        <li className="flex flex-col gap-1">
          <span className="px-2 text-ui-compact leading-5 font-semibold text-ink">{t('unplaced')}</span>
          <OutlineList items={unplaced} scope={scope} label={t('unplaced')} />
        </li>
      )}
    </ul>
  )
}
