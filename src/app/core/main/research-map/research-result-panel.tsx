'use client'

// Fork（almanac ALMNC-96.7／P07）：一次研究的結果。純呈現，只吃 run 與它收集到的證據。
// 模型寫的、網頁抓的文字一律當純文字顯示（不解析 Markdown／HTML，所以沒有遠端圖片、連結或 iframe）。
// 引文比對只說「這段字在哪裡找得到」，任何等級都不能寫成「已查證」。
import { useState } from 'react'
import { useTranslations } from 'next-intl'
import type { ResearchProposalRefusal } from '@/lib/research-map/proposals'
import type { ResearchAnswer, ResearchDiagnostic, ResearchEvidence, ResearchRun, ResearchScope } from '@/lib/research-map/types'
import { BUTTON, NOTICE, TEXT } from './research-ui'

const STANCES = ['supports', 'contradicts', 'uncertain'] as const
/** 有自己說明的原因；其他原因只顯示狀態那一句。 */
const REASONS = [
  'no-search-capability', 'search-failed', 'no-results', 'no-usable-sources', 'model-unavailable', 'model-error', 'invalid-output',
  'timeout', 'input-too-large',
] as const
const START_FAILURE = 'start:'

const PLAIN = 'whitespace-pre-wrap [overflow-wrap:anywhere]'
const QUOTE = `${NOTICE} ${PLAIN} max-h-32 overflow-y-auto rounded-(--r) border border-line-soft p-2 outline-none focus-visible:ring-2 focus-visible:ring-ink`
const HEADING = 'text-ui-compact font-semibold leading-5 text-ink'

function StateMessage({ run }: { run: ResearchRun }) {
  const t = useTranslations('researchMap.result')
  const { status, stopReason = '' } = run
  const explained = status === 'failed' || status === 'unavailable'
  const reason = explained ? REASONS.find(item => item === stopReason) : undefined
  const message = explained && stopReason.startsWith(START_FAILURE)
    ? t(stopReason === 'start:budget-exhausted' ? 'reason.start:budget-exhausted' : 'reason.start')
    : reason ? t(`reason.${reason}`) : t(`state.${status}`)
  return <p role="status" className={TEXT}>{message}</p>
}

/** 一則證據：名稱、引文、核對等級與網址。網址只是文字，不是連結。 */
function Evidence({ item }: { item: ResearchEvidence }) {
  const t = useTranslations('researchMap.result')
  return (
    <>
      <p className={`${TEXT} ${PLAIN}`}>{item.title}</p>
      <p className={NOTICE}>{t(`check.${item.check}`)}</p>
      {item.url && <p className={`${NOTICE} [overflow-wrap:anywhere]`}>{item.url}</p>}
      <blockquote tabIndex={0} className={QUOTE}>{item.quote}</blockquote>
    </>
  )
}

function Claim({ claim, evidence }: { claim: ResearchAnswer['claims'][number], evidence: ReadonlyMap<string, ResearchEvidence> }) {
  const t = useTranslations('researchMap.result')
  const cited = [...new Set(claim.evidenceIds)]
  return (
    <li className="flex flex-col gap-1">
      <p className={`${TEXT} ${PLAIN}`}>{claim.text}</p>
      {cited.length === 0 ? <p className={NOTICE}>{t('noCitation')}</p> : (
        <ul aria-label={t('citations')} className="flex flex-col gap-2 border-l border-line-soft pl-2">
          {cited.map(id => {
            const item = evidence.get(id)
            return (
              <li key={id} className="flex flex-col gap-0.5">
                {item ? <Evidence item={item} /> : <p className={NOTICE}>{t('missingEvidence')}</p>}
              </li>
            )
          })}
        </ul>
      )}
    </li>
  )
}

function Answer({ answer, evidence }: { answer: ResearchAnswer, evidence: readonly ResearchEvidence[] }) {
  const t = useTranslations('researchMap.result')
  const byId = new Map(evidence.map(item => [item.id, item]))
  return (
    <>
      <section aria-label={t('summary')} className="flex flex-col gap-1">
        <h4 className={HEADING}>{t('summary')}</h4>
        <p className={`${TEXT} ${PLAIN}`}>{answer.summary}</p>
      </section>
      {STANCES.map(stance => {
        const claims = answer.claims.filter(claim => claim.stance === stance)
        return (
          <section key={stance} aria-label={t(`stance.${stance}`)} className="flex flex-col gap-1">
            <h4 className={HEADING}>{t(`stance.${stance}`)}</h4>
            {claims.length === 0 ? <p className={NOTICE}>{t('noClaims')}</p> : (
              <ul className="flex flex-col gap-2">
                {claims.map((claim, index) => <Claim key={index} claim={claim} evidence={byId} />)}
              </ul>
            )}
          </section>
        )
      })}
      <section aria-label={t('gaps')} className="flex flex-col gap-1">
        <h4 className={HEADING}>{t('gaps')}</h4>
        {answer.gaps.length === 0 ? <p className={NOTICE}>{t('noGaps')}</p> : (
          <ul className="flex list-disc flex-col gap-0.5 pl-4">
            {answer.gaps.map((gap, index) => <li key={index} className={`${TEXT} ${PLAIN}`}>{gap}</li>)}
          </ul>
        )}
      </section>
    </>
  )
}

export async function loadResearchDiagnostic(scope: ResearchScope, id: string): Promise<ResearchDiagnostic | null> {
  const [{ createResearchRepository }, { researchDbDeps }] = await Promise.all([
    import('@/lib/research-map/repository'), import('@/db/research-map'),
  ])
  return createResearchRepository(researchDbDeps).getDiagnostic(scope, id)
}

/** 不合格的回覆原文：按了才讀，標明不是研究結果。 */
export function ModelDiagnostic({ load }: { load: () => Promise<ResearchDiagnostic | null> }) {
  const t = useTranslations('researchMap.result.diagnostic')
  const [state, setState] = useState<{ raw: string } | 'none' | 'failed' | null>(null)
  const show = async () => {
    try {
      const diagnostic = await load()
      setState(diagnostic ? { raw: diagnostic.raw } : 'none')
    } catch (error) {
      console.warn('[research-map] load diagnostic failed:', error)
      setState('failed')
    }
  }
  if (typeof state === 'object' && state) {
    return (
      <div className="flex flex-col gap-1">
        <p className={NOTICE}>{t('note')}</p>
        <pre role="region" aria-label={t('label')} tabIndex={0} className={`${QUOTE} font-sans`}>{state.raw}</pre>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <button type="button" className={BUTTON} onClick={() => void show()}>{t('show')}</button>
      {state && <p role="alert" className={NOTICE}>{t(state)}</p>}
    </div>
  )
}

/** Fork（almanac ALMNC-96.8／P08）：「交給指揮官」的狀態。沒有給就沒有這一區（研究沒完成、過期、唯讀）。 */
export interface ResearchHandoverView {
  status: 'available' | 'running' | 'sent' | 'proposed'
  /** 工作稿有沒存好的修改或唯讀。 */
  disabled: boolean
  /** researchMap.proposal.refused 的原因鍵。 */
  failure: ResearchProposalRefusal | null
  onHandover: () => void
  onCancel: () => void
  onOpenWorkbench?: () => void
}

function Handover({ view }: { view: ResearchHandoverView }) {
  const t = useTranslations('researchMap.proposal')
  const { status } = view
  return (
    <div className="flex flex-col items-start gap-1 border-t border-line-soft pt-2">
      {view.failure && <p role="alert" className={TEXT}>{t(`refused.${view.failure}`)}</p>}
      {status === 'available' && (
        <>
          <button type="button" className={BUTTON} disabled={view.disabled} onClick={view.onHandover}>{t('handover')}</button>
          <p className={NOTICE}>{t('handoverNote')}</p>
        </>
      )}
      {status === 'running' && (
        <>
          <p className={TEXT}>{t('running')}</p>
          <button type="button" className={BUTTON} onClick={view.onCancel}>{t('cancel')}</button>
        </>
      )}
      {(status === 'sent' || status === 'proposed') && (
        <>
          <p className={TEXT}>{t(status === 'sent' ? 'sent' : 'already')}</p>
          {view.onOpenWorkbench && <button type="button" className={BUTTON} onClick={view.onOpenWorkbench}>{t('openWorkbench')}</button>}
        </>
      )}
    </div>
  )
}

export function ResearchResultPanel({ run, evidence, outdated, loadDiagnostic, handover }: {
  run: ResearchRun
  evidence: readonly ResearchEvidence[]
  /** 研究之後問題或材料改過。 */
  outdated: boolean
  loadDiagnostic: () => Promise<ResearchDiagnostic | null>
  handover?: ResearchHandoverView
}) {
  const t = useTranslations('researchMap.result')
  const { answer, provenance, sourceFailures = [] } = run
  const finished = run.status !== 'queued' && run.status !== 'running'
  return (
    <section aria-label={t('title')} className="flex flex-col gap-3 rounded-(--r) border border-line p-2">
      <h3 className={`${HEADING} [overflow-wrap:anywhere]`}>{t('question', { name: run.input.question })}</h3>
      <StateMessage run={run} />
      {outdated && <p className={TEXT}>{t('outdated')}</p>}
      {run.stopReason === 'invalid-output' && <ModelDiagnostic key={run.id} load={loadDiagnostic} />}
      {sourceFailures.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className={TEXT}>{t('failures', { count: sourceFailures.length })}</p>
          <ul aria-label={t('failureList')} className="flex flex-col gap-0.5">
            {sourceFailures.map((failure, index) => <li key={index} className={`${NOTICE} [overflow-wrap:anywhere]`}>{failure.url}</li>)}
          </ul>
        </div>
      )}
      {answer && <Answer answer={answer} evidence={evidence} />}
      {finished && answer && evidence.length === 0 && <p className={NOTICE}>{t('noEvidence')}</p>}
      {evidence.length > 0 && (
        <section aria-label={t(answer ? 'evidence' : 'partialEvidence')} className="flex flex-col gap-1">
          <h4 className={HEADING}>{t(answer ? 'evidence' : 'partialEvidence')}</h4>
          <ul className="flex flex-col gap-2">
            {evidence.map(item => <li key={item.id} className="flex flex-col gap-0.5"><Evidence item={item} /></li>)}
          </ul>
        </section>
      )}
      {provenance?.answerModel && <p className={NOTICE}>{t('answerModel', { ...provenance.answerModel })}</p>}
      {provenance?.searchProvider && <p className={NOTICE}>{t('searchProvider', { provider: provenance.searchProvider })}</p>}
      {handover && <Handover view={handover} />}
    </section>
  )
}
