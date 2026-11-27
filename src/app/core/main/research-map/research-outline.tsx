'use client'

// Fork（almanac ALMNC-96.3；折疊是 ALMNC-96.4）：研究圖的文字大綱。和圖形吃同一份 ResearchGraph、共用 store 的選取，是不靠圖形的完整入口。
// 巢狀清單＋原生按鈕（Tab／Enter／空白鍵）；沒有做方向鍵導覽，所以不宣告 tree。
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { buildResearchTree, type ResearchTreeItem } from '@/lib/research-map/layout'
import { openResearchNote } from '@/lib/research-map/open'
import type { ResearchGraph, ResearchNode, ResearchScope } from '@/lib/research-map/types'
import { cn } from '@/lib/utils'
import { useResearchMapStore } from '@/stores/research-map'

const ITEM = 'flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-(--r) px-2 py-1.5 text-left text-ui-compact leading-5 text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink aria-[current=true]:bg-hover'
const LINK = 'cursor-pointer rounded-(--r-kbd) text-ink underline underline-offset-2 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink'

const TOGGLE = 'mt-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--r-kbd) text-muted-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink'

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

function OutlineRow({ item, scope }: { item: ResearchTreeItem, scope: ResearchScope }) {
  const t = useTranslations('researchMap.outline')
  const { node, children } = item
  const override = useResearchMapStore(state => state.viewCollapsed[node.instanceId])
  const setCollapsed = useResearchMapStore(state => state.setCollapsed)
  const collapsible = children.length > 0
  const collapsed = collapsible && (override ?? node.layout?.collapsed ?? false)
  return (
    <li>
      <div className="flex items-start gap-1">
        {collapsible ? (
          <button
            type="button"
            className={TOGGLE}
            aria-expanded={!collapsed}
            aria-label={t(collapsed ? 'expand' : 'collapse', { name: node.title })}
            onClick={() => void setCollapsed(node.instanceId, !collapsed)}
          >
            {collapsed ? <ChevronRight className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
          </button>
        ) : <span className="size-6 shrink-0" aria-hidden />}
        <div className="min-w-0 flex-1">
          <OutlineEntry node={node} scope={scope} />
        </div>
      </div>
      {collapsible && !collapsed && <OutlineList items={children} scope={scope} label={t('children', { name: node.title })} nested />}
    </li>
  )
}

function OutlineList({ items, scope, label, nested }: { items: ResearchTreeItem[], scope: ResearchScope, label?: string, nested?: boolean }) {
  return (
    <ul aria-label={label} className={cn('flex flex-col gap-0.5', nested && 'ml-3 border-l border-line-soft pl-2')}>
      {items.map(item => <OutlineRow key={item.node.instanceId} item={item} scope={scope} />)}
    </ul>
  )
}

export function ResearchOutline({ graph, scope }: { graph: ResearchGraph, scope: ResearchScope }) {
  const t = useTranslations('researchMap.outline')
  const { roots, unplaced } = useMemo(() => buildResearchTree(graph), [graph])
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
