'use client'

// Fork（almanac ALMNC-96.3／96.4）：研究圖頁面——標題、返回、狀態區與版面。
// 版面組合全部在 ReadyContent：圖形區、選定節點、文字大綱各自獨立，只靠同一份 data 和 store 的 selectedId 同步；
// 目前是版面 A（暫定，尚未正式選定），要改版面只動 ReadyContent。
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { EmptyState } from '@/components/v3/empty-state'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchMapData } from '@/lib/research-map/load'
import { currentResearchScope } from '@/lib/research-map/scope'
import type { ResearchScope } from '@/lib/research-map/types'
import { cn } from '@/lib/utils'
import { researchDraftKey, useResearchMapStore, type ResearchMapView } from '@/stores/research-map'
import { PageHeader, PageSurface } from '../page-ui'
import { useResearchBackup, type ResearchBackup } from './research-backup'
import { ResearchExpansionPanel } from './research-expansion-panel'
import { ResearchGraph } from './research-graph'
import { ResearchInspector } from './research-inspector'
import { ResearchOutline } from './research-outline'
import { ResearchProblems } from './research-problems'
import { ResearchRuns } from './research-runs'
import { ResearchStartPanel } from './research-start-panel'
import { ResearchToolbar } from './research-toolbar'
import { BUTTON, NOTICE } from './research-ui'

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

/**
 * 版面 A：左邊圖形、右邊面板（上：選定節點；下：文字大綱與問題清單）。
 * 依研究圖自己的寬度（container query）決定左右或上下，不看視窗寬度：左右側欄開著時可用寬度差很多。
 */
function ReadyContent({ data, backup }: { data: ResearchMapData, backup: ResearchBackup }) {
  const t = useTranslations('researchMap')
  return (
    <>
      <ResearchToolbar data={data} backup={backup} />
      {isEmpty(data) && <EmptyState text={t('empty')} />}
      <div className="@container flex flex-1 flex-col">
        <div className="flex flex-col gap-3 @[36rem]:grid @[36rem]:min-h-112 @[36rem]:flex-1 @[36rem]:basis-0 @[36rem]:grid-cols-[minmax(0,1.2fr)_minmax(16rem,0.8fr)] @[36rem]:grid-rows-[minmax(0,1fr)]">
          <ResearchGraph data={data} className="h-104 @[36rem]:h-auto @[36rem]:min-h-0" />
          <aside aria-label={t('side')} className="flex min-w-0 flex-col gap-3 @[36rem]:min-h-0 @[36rem]:border-l @[36rem]:border-line-soft @[36rem]:pl-3">
            {/* 兩塊各自捲動：捲大綱時選定節點的動作不會跑掉，也不會蓋住聚焦中的大綱項目。 */}
            <ResearchInspector data={data} className="flex flex-col gap-2 @[36rem]:max-h-[60%] @[36rem]:shrink-0 @[36rem]:overflow-y-auto @[36rem]:p-0.5" />
            <div className="flex flex-col gap-3 @[36rem]:min-h-0 @[36rem]:flex-1 @[36rem]:overflow-y-auto @[36rem]:p-0.5">
              <ResearchStartPanel data={data} />
              <ResearchExpansionPanel data={data} />
              {/* 空領域仍列出領域本身：第一個問題要掛在它底下。 */}
              <section className="flex flex-col gap-2">
                <SectionLabel as="h2" underline>{t('outline.title')}</SectionLabel>
                <ResearchOutline graph={data.graph} scope={data.scope} />
              </section>
              <ResearchProblems graph={data.graph} />
              <ResearchRuns data={data} />
            </div>
          </aside>
        </div>
      </div>
    </>
  )
}

/**
 * 讀不到資料庫時，記憶體裡還沒存好的草稿仍要拿得出來。
 * 只認目前筆記庫的草稿（兩庫可能有同一個 MOC 編號）；還不知道目前是哪一庫就不顯示。
 */
function DraftRescue({ backup }: { backup: ResearchBackup }) {
  const t = useTranslations('researchMap.backup')
  const mocId = useResearchMapStore(state => state.mocId)
  const [scope, setScope] = useState<ResearchScope | null>(null)
  const key = scope && mocId ? researchDraftKey(scope, mocId) : null
  const draft = useResearchMapStore(state => key ? state.drafts[key] : undefined)

  useEffect(() => {
    let cancelled = false
    void readScope().then(value => { if (!cancelled) setScope(value) })
    return () => { cancelled = true }
  }, [])

  if (!draft || !mocId) return null
  const exportDraft = async () => {
    // 按下去的當下再確認一次：畫出按鈕之後筆記庫可能又換了。
    const current = await readScope()
    if (!current || researchDraftKey(current, mocId) !== key) {
      setScope(current)
      return
    }
    await backup.exportDraft(draft.workspace, true)
  }
  return (
    <button type="button" className={BUTTON} disabled={backup.busy} onClick={() => void exportDraft()}>
      {t('rescue')}
    </button>
  )
}

const readScope = () => currentResearchScope().catch(() => null)

export function ResearchMapPage() {
  const t = useTranslations('researchMap')
  const view = useResearchMapStore(state => state.view)
  const load = useResearchMapStore(state => state.load)
  const returnToDomain = useResearchMapStore(state => state.returnToDomain)
  const back = useRef<HTMLButtonElement>(null)
  const backup = useResearchBackup()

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
        {/* 讀好之後用滿整頁寬度和高度；載入與錯誤訊息維持閱讀寬度。 */}
        <div className={cn('flex flex-col gap-3 p-4', view.status === 'ready' ? 'min-h-full' : 'mx-auto max-w-ui-reading')}>
          <Status view={view} />
          {view.status === 'error' && (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="text-ui-compact leading-5 text-ink">{t(`errors.${view.reason}`)}</p>
              <button type="button" className={BUTTON} onClick={retry}>{t('retry')}</button>
              <DraftRescue backup={backup} />
            </div>
          )}
          {view.status === 'ready' && <ReadyContent data={view.data} backup={backup} />}
          {backup.content}
        </div>
      </div>
    </PageSurface>
  )
}
