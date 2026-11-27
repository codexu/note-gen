'use client'

// Fork（almanac ALMNC-96.6／P06、96.7／P07）：研究圖的「研究紀錄」：這份工作稿跑過的研究、取消、重新執行與看結果。
// 這裡不呼叫模型或搜尋，動作都交給研究執行層。
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import { useAgentTaskStore } from '@/lib/agent-tasks'
import { isActiveResearchStatus } from '@/lib/research-map/coordinator'
import { isResearchSubjectCurrent } from '@/lib/research-map/freeze'
import type { ResearchMapData } from '@/lib/research-map/load'
import type { ResearchEvidence, ResearchRun } from '@/lib/research-map/types'
import { researchDraftKey, useResearchMapStore } from '@/stores/research-map'
import { refusalKey, type ResearchRefusalKey } from './research-refusal'
import { loadResearchDiagnostic, ResearchResultPanel } from './research-result-panel'
import { BUTTON, NOTICE, TEXT } from './research-ui'

type Failure = ResearchRefusalKey | 'load'

const ACTIVE_REFRESH_MS = 500

const runtime = () => import('@/lib/research-map/runtime')

async function repository() {
  const [{ createResearchRepository }, { researchDbDeps }] = await Promise.all([
    import('@/lib/research-map/repository'), import('@/db/research-map'),
  ])
  return createResearchRepository(researchDbDeps)
}

/**
 * 沒有指定時顯示最新一次「有結果」的研究：之後取消、失敗或還在跑的那幾次不能把它蓋掉。
 * 一次結果都沒有時顯示最新一次，讓使用者看得到原因。runs 由新到舊。
 */
function defaultShown(runs: readonly ResearchRun[]): ResearchRun | undefined {
  return runs.find(run => run.answer) ?? runs[0]
}

function ShownResult({ data, run, latest }: { data: ResearchMapData, run: ResearchRun, latest: ResearchRun }) {
  const t = useTranslations('researchMap.runs')
  const [loaded, setLoaded] = useState<{ runId: string, evidence: ResearchEvidence[] } | null>(null)

  useEffect(() => {
    let cancelled = false
    repository().then(repo => repo.listEvidence(data.scope, run.id)).then(
      evidence => { if (!cancelled) setLoaded({ runId: run.id, evidence }) },
      error => console.warn('[research-map] list evidence failed:', error),
    )
    return () => { cancelled = true }
    // revision：進行中的研究會先寫證據、再寫結果。
  }, [data.scope, run.id, run.revision])

  // 換看另一次研究時，舊的證據不能配上新的結果。
  if (loaded?.runId !== run.id) return null
  return (
    <>
      <ResearchResultPanel
        run={run} evidence={loaded.evidence}
        outdated={Boolean(run.answer) && !isResearchSubjectCurrent(data.workspace, run.input)}
        loadDiagnostic={() => loadResearchDiagnostic(data.scope, run.id)}
      />
      {latest.id !== run.id && <p className={NOTICE}>{t('notLatest', { status: t(`status.${latest.status}`) })}</p>}
    </>
  )
}

export function ResearchRuns({ data }: { data: ResearchMapData }) {
  const t = useTranslations('researchMap.runs')
  const [runs, setRuns] = useState<ResearchRun[]>([])
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  /** 使用者點開的那一次；null＝照預設。 */
  const [chosen, setChosen] = useState<string | null>(null)
  const version = useResearchMapStore(state => state.runsVersion)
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
      const next = await (await repository()).listRuns(data.scope, data.workspaceId)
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
  }, [reload, tasks, version])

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
      setFailure(refusalKey((error as { reason?: string }).reason))
    } finally {
      setBusy(false)
      await reload()
    }
  }

  if (!runs.length && failure !== 'load') return null
  const shown = runs.find(run => run.id === chosen) ?? defaultShown(runs)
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
              <button
                type="button" className={BUTTON} aria-pressed={shown?.id === run.id} aria-label={t('viewNamed', { name })}
                onClick={() => setChosen(run.id)}
              >
                {t('view')}
              </button>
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
      {shown && <ShownResult data={data} run={shown} latest={runs[0]} />}
    </section>
  )
}
