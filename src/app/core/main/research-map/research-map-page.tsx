'use client'

// Fork（almanac ALMNC-96.3／96.4）：研究圖頁面的最小外框——標題、返回、狀態區、編輯工具列、文字大綱、問題清單。
// 圖形、節點卡與最終排版是下一步（S5），掛在 ReadyContent 裡、和大綱共用同一份 graph、store 的 selectedId 與編輯動作；
// 節點位置用 lib/research-map/layout 的 layoutResearchGraph。
import { useRef } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { EmptyState } from '@/components/v3/empty-state'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchMapData } from '@/lib/research-map/load'
import { useResearchMapStore, type ResearchMapView } from '@/stores/research-map'
import { PageHeader, PageSurface } from '../page-ui'
import { useResearchBackup, type ResearchBackup } from './research-backup'
import { ResearchOutline } from './research-outline'
import { ResearchProblems } from './research-problems'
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

function ReadyContent({ data, backup }: { data: ResearchMapData, backup: ResearchBackup }) {
  const t = useTranslations('researchMap')
  return (
    <>
      <ResearchToolbar data={data} backup={backup} />
      {isEmpty(data) && <EmptyState text={t('empty')} />}
      {/* 空領域仍列出領域本身：第一個問題要掛在它底下。 */}
      <section className="flex flex-col gap-2">
        <SectionLabel as="h2" underline>{t('outline.title')}</SectionLabel>
        <ResearchOutline graph={data.graph} scope={data.scope} />
      </section>
      <ResearchProblems graph={data.graph} />
    </>
  )
}

/** 讀不到資料庫時，記憶體裡還沒存好的草稿仍要拿得出來。 */
function DraftRescue({ backup }: { backup: ResearchBackup }) {
  const t = useTranslations('researchMap.backup')
  const draft = useResearchMapStore(state => Object.values(state.drafts).find(item => item.workspace.mocId === state.mocId))
  if (!draft) return null
  return (
    <button type="button" className={BUTTON} disabled={backup.busy} onClick={() => void backup.exportDraft(draft.workspace, true)}>
      {t('rescue')}
    </button>
  )
}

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
        <div className="mx-auto flex max-w-ui-reading flex-col gap-4 p-4">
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
