'use client'

// Fork（almanac ALMNC-96.3）：研究圖頁面的最小外框——標題、返回、狀態區、文字大綱、問題清單。只讀。
// 圖形、節點卡與最終排版是下一步（S5），掛在 ReadyContent 裡、和大綱共用同一份 graph 與 store 的 selectedId。
import { useRef } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { V3_BUTTON_SHAPE } from '@/components/v3/button-shape'
import { EmptyState } from '@/components/v3/empty-state'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchMapData } from '@/lib/research-map/load'
import { cn } from '@/lib/utils'
import { useResearchMapStore, type ResearchMapView } from '@/stores/research-map'
import { PageHeader, PageSurface } from '../page-ui'
import { ResearchOutline } from './research-outline'
import { ResearchProblems } from './research-problems'

const BUTTON = cn(V3_BUTTON_SHAPE, 'inline-flex h-7 cursor-pointer items-center gap-1 border border-line px-2 text-ui-compact text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ink')
const NOTICE = 'text-ui-compact leading-5 text-muted-ink'

/** 沒有章節、收錄、問題，只剩領域本身。投影有任何 problem 都不算空。 */
const isEmpty = ({ graph }: ResearchMapData) => graph.nodes.length <= 1 && graph.problems.length === 0

function Status({ view }: { view: ResearchMapView }) {
  const t = useTranslations('researchMap')
  let lines: string[] = []
  if (view.status === 'loading') lines = [t('loading')]
  else if (view.status === 'ready') {
    const { graph, conflict, workspaceId } = view.data
    const count = (kind: string) => graph.nodes.filter(node => node.kind === kind).length
    lines = [
      t('status.summary', { chapters: count('chapter'), notes: count('note'), questions: count('question'), problems: graph.problems.length }),
      ...(conflict ? [t('status.conflict')] : []),
      ...(workspaceId === null ? [t('status.noWorkspace')] : []),
    ]
  }
  // 一直掛著，內容換掉時讀屏軟體才會唸出來。
  return (
    <div role="status" className="flex flex-col gap-1">
      {lines.map(line => <p key={line} className={NOTICE}>{line}</p>)}
    </div>
  )
}

function ReadyContent({ data }: { data: ResearchMapData }) {
  const t = useTranslations('researchMap')
  if (isEmpty(data)) return <EmptyState text={t('empty')} />
  return (
    <>
      <section className="flex flex-col gap-2">
        <SectionLabel as="h2" underline>{t('outline.title')}</SectionLabel>
        <ResearchOutline graph={data.graph} scope={data.scope} />
      </section>
      <ResearchProblems graph={data.graph} />
    </>
  )
}

export function ResearchMapPage() {
  const t = useTranslations('researchMap')
  const view = useResearchMapStore(state => state.view)
  const load = useResearchMapStore(state => state.load)
  const returnToDomain = useResearchMapStore(state => state.returnToDomain)
  const back = useRef<HTMLButtonElement>(null)

  const retry = () => {
    // 重試按鈕會隨著讀取中消失；焦點先移到返回鈕，鍵盤使用者和 Escape 才不會掉出這一頁。
    back.current?.focus()
    void load()
  }

  return (
    <PageSurface label={t('page.title')} onDismiss={returnToDomain} className="bg-bg text-ink">
      <PageHeader
        title={t('page.title')}
        subtitle={view.status === 'ready' ? view.data.graph.moc.name : undefined}
        onBack={returnToDomain}
        actions={(
          <button ref={back} type="button" className={BUTTON} onClick={returnToDomain}>
            <ChevronLeft className="size-4" aria-hidden />{t('page.back')}
          </button>
        )}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-ui-reading flex-col gap-4 p-4">
          <Status view={view} />
          {view.status === 'error' && (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="text-ui-compact leading-5 text-ink">{t(`errors.${view.reason}`)}</p>
              <button type="button" className={BUTTON} onClick={retry}>{t('retry')}</button>
            </div>
          )}
          {view.status === 'ready' && <ReadyContent data={view.data} />}
        </div>
      </div>
    </PageSurface>
  )
}
