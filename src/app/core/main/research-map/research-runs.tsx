'use client'

// Fork（almanac ALMNC-96.6／P06）：研究圖的「研究紀錄」：這份工作稿跑過的研究、取消與重新執行。
// 結果內容的呈現是 P07。這裡不呼叫模型或搜尋，動作都交給研究執行層。
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import { useAgentTaskStore } from '@/lib/agent-tasks'
import { isActiveResearchStatus } from '@/lib/research-map/coordinator'
import type { ResearchMapData } from '@/lib/research-map/load'
import type { ResearchRun } from '@/lib/research-map/types'
import { researchDraftKey, useResearchMapStore } from '@/stores/research-map'
import { BUTTON, NOTICE, TEXT } from './research-ui'

/** 畫面上有對應說明的拒絕原因；其他一律顯示一般的失敗訊息。 */
const REFUSALS = [
  'feature-disabled', 'scope-changed', 'role-disabled', 'stale-input', 'public-web-disabled', 'model-unavailable', 'active-run',
  'budget-exhausted', 'input-changed', 'materials-changed', 'run-active', 'frozen', 'not-found',
] as const
type Failure = typeof REFUSALS[number] | 'other' | 'load'

const ACTIVE_REFRESH_MS = 500

const runtime = () => import('@/lib/research-map/runtime')

async function listRuns(data: ResearchMapData, workspaceId: string): Promise<ResearchRun[]> {
  const [{ createResearchRepository }, { researchDbDeps }] = await Promise.all([
    import('@/lib/research-map/repository'), import('@/db/research-map'),
  ])
  return createResearchRepository(researchDbDeps).listRuns(data.scope, workspaceId)
}

export function ResearchRuns({ data }: { data: ResearchMapData }) {
  const t = useTranslations('researchMap.runs')
  const [runs, setRuns] = useState<ResearchRun[]>([])
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  // 研究任務的狀態一變（開跑、結束、取消）就重讀 run；run 才是狀態來源。
  const tasks = useAgentTaskStore(state => state.tasks
    .filter(task => task.kind === 'research').map(task => `${task.id}:${task.status}`).join('|'))
  // 工作稿還有沒存好的修改時，資料庫裡是舊版本，不能拿來重跑。
  const unsaved = useResearchMapStore(state => Boolean(state.drafts[researchDraftKey(data.scope, data.workspace.mocId)]))
  const reading = useRef(0)

  const reload = useCallback(async () => {
    const current = ++reading.current
    if (data.workspaceId === null) {
      setRuns([])
      return
    }
    try {
      const next = await listRuns(data, data.workspaceId)
      if (current !== reading.current) return
      setRuns([...next].reverse())
      setFailure(previous => previous === 'load' ? null : previous)
    } catch (error) {
      console.warn('[research-map] list runs failed:', error)
      if (current === reading.current) setFailure('load')
    }
  }, [data])

  useEffect(() => {
    void reload()
  }, [reload, tasks])

  // 任務一開跑就是進行中，之後 run 才被認領、寫入結果；有沒做完的就定時重讀，畫面才不會停在舊狀態。
  const polling = runs.some(run => isActiveResearchStatus(run.status))
  useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(() => void reload(), ACTIVE_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [polling, reload])

  const act = async (action: (api: Awaited<ReturnType<typeof runtime>>) => Promise<unknown>) => {
    setBusy(true)
    setFailure(null)
    try {
      await action(await runtime())
    } catch (error) {
      console.warn('[research-map] research action failed:', error)
      const reason = (error as { reason?: string }).reason
      setFailure(REFUSALS.find(item => item === reason) ?? 'other')
    } finally {
      setBusy(false)
      await reload()
    }
  }

  if (!runs.length && failure !== 'load') return null
  return (
    <section className="flex flex-col gap-2">
      <SectionLabel as="h2" underline>{t('title')}</SectionLabel>
      {failure && <p role="alert" className={TEXT}>{failure === 'load' ? t('loadFailed') : t(`refused.${failure}`)}</p>}
      <ul aria-label={t('title')} className="flex flex-col gap-2">
        {runs.map(run => {
          const active = isActiveResearchStatus(run.status)
          const name = run.input.question
          return (
            <li key={run.id} className="flex flex-wrap items-center gap-2">
              <span className={`${TEXT} min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]`}>{name}</span>
              <span className={NOTICE}>{t(`status.${run.status}`)}</span>
              {active ? (
                <button
                  type="button" className={BUTTON} disabled={busy} aria-label={t('cancelNamed', { name })}
                  onClick={() => void act(api => api.cancelResearch(data.scope, run.id))}
                >
                  {t('cancel')}
                </button>
              ) : (
                <button
                  type="button" className={BUTTON} disabled={busy || data.conflict || unsaved} aria-label={t('retryNamed', { name })}
                  onClick={() => void act(api => api.retryResearch(data.scope, run.id))}
                >
                  {t('retry')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
