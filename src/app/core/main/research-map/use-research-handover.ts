'use client'

// Fork（almanac ALMNC-96.8／P08）：研究結果上的「交給指揮官」。只有按下按鈕才會請指揮官提案。
import { useEffect, useRef, useState } from 'react'
import type { ResearchMapData } from '@/lib/research-map/load'
import { openResearchInWorkbench } from '@/lib/research-map/open-workbench'
import { researchRefusalOf } from '@/lib/research-map/proposal-refusal'
import type { ResearchProposalRefusal } from '@/lib/research-map/proposals'
import type { ResearchRun } from '@/lib/research-map/types'
import type { ResearchHandoverView } from './research-result-panel'

const proposalRuntime = () => import('@/lib/research-map/proposal-runtime')

type State = { status: 'hidden' | ResearchHandoverView['status'], itemKey?: string, failure: ResearchProposalRefusal | null }

const HIDDEN: State = { status: 'hidden', failure: null }

/** 沒有可以做的事就回 undefined。run 由呼叫端用 key 分開，換看別次研究不會帶著這次的狀態。 */
export function useResearchHandover(
  data: ResearchMapData, run: ResearchRun, outdated: boolean, unsaved: boolean,
): ResearchHandoverView | undefined {
  const [state, setState] = useState<State>(HIDDEN)
  const running = useRef<AbortController | null>(null)
  // 畫面上已經看得出問題或材料改過（outdated）就立刻收起，不等研究庫。
  const finished = Boolean(run.answer) && (run.status === 'ready' || run.status === 'insufficient') && !outdated

  // 能不能交給指揮官以研究庫的檢查為準（筆記庫、功能開關、過期）；run、工作稿版本或存檔狀態一變就再問一次。
  useEffect(() => {
    if (!finished) {
      setState(HIDDEN)
      return
    }
    let cancelled = false
    proposalRuntime().then(runtime => runtime.researchHandoverState(data.scope, run.id)).then(
      value => {
        if (cancelled || running.current) return
        setState(previous => value.state === 'blocked' ? HIDDEN
          : value.state === 'available' ? { status: 'available', failure: previous.failure }
            : { status: previous.status === 'sent' ? 'sent' : 'proposed', itemKey: value.itemKey, failure: null })
      },
      error => console.warn('[research-map] check handover failed:', error),
    )
    return () => { cancelled = true }
  }, [data.scope, data.workspace.revision, finished, run.id, run.revision, unsaved])

  if (!finished || state.status === 'hidden') return undefined

  const onHandover = async () => {
    if (running.current) return
    const controller = new AbortController()
    running.current = controller
    setState({ status: 'running', failure: null })
    try {
      const runtime = await proposalRuntime()
      const publication = await runtime.handResearchToCommander(data.scope, run.id, controller.signal)
      setState({ status: 'sent', failure: null, ...runtime.proposalItemKey(publication) })
    } catch (error) {
      console.warn('[research-map] hand to commander failed:', error)
      const failure = researchRefusalOf(error) ?? 'start-failed'
      setState({ status: failure === 'already-proposed' ? 'proposed' : 'available', failure })
    } finally {
      running.current = null
    }
  }

  const { itemKey } = state
  return {
    status: state.status, failure: state.failure, disabled: data.conflict || unsaved,
    onHandover: () => void onHandover(),
    onCancel: () => running.current?.abort(),
    ...(itemKey ? { onOpenWorkbench: () => openResearchInWorkbench(itemKey) } : {}),
  }
}
