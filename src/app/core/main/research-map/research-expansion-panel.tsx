'use client'

// Fork（almanac ALMNC-96.7／P07 AC4）：子題建議的預覽。確認前只在記憶體裡；按「加入工作稿」才改圖。
import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import type { ResearchMapData } from '@/lib/research-map/load'
import type { ExpansionResult } from '@/lib/research-map/expansion'
import type { ResearchDiagnostic } from '@/lib/research-map/types'
import { expansionTargetMatches, useResearchMapStore, type ResearchExpansion } from '@/stores/research-map'
import { loadResearchDiagnostic, ModelDiagnostic } from './research-result-panel'
import { BUTTON, CHECKBOX, NOTICE, TEXT } from './research-ui'

const STATES = [
  'model-unavailable', 'model-error', 'invalid-output', 'input-too-large', 'timeout', 'cancelled', 'stale',
] as const

function stateOf(outcome: Extract<ExpansionResult, { reason: string }>): typeof STATES[number] {
  if (outcome.status === 'cancelled' || outcome.status === 'stale') return outcome.status
  return STATES.find(item => item === outcome.reason) ?? 'model-error'
}

function Suggestions({ data, expansion, suggestions }: {
  data: ResearchMapData, expansion: ResearchExpansion, suggestions: Extract<ExpansionResult, { status: 'ready' }>['suggestions']
}) {
  const t = useTranslations('researchMap.expansion')
  const addSuggestions = useResearchMapStore(state => state.addSuggestions)
  const dismiss = useResearchMapStore(state => state.dismissExpansion)
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set())
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const outdated = !expansionTargetMatches(data.workspace, expansion.target)
  const chosen = suggestions.filter((_, index) => !skipped.has(index)).map(item => item.text)

  const add = async () => {
    setBusy(true)
    // 存不進資料庫時修改留在草稿裡，工具列會說明並提供重試。
    const result = await addSuggestions(chosen)
    setFailed(result === 'stale')
    setBusy(false)
  }

  return (
    <>
      {suggestions.length === 0 ? <p className={NOTICE}>{t('empty')}</p> : (
        <>
          <p className={NOTICE}>{t('notice')}</p>
          <ul aria-label={t('list')} className="flex flex-col gap-1">
            {suggestions.map((item, index) => (
              <li key={index}>
                <label className={`${TEXT} flex items-start gap-2`}>
                  <input
                    type="checkbox" className={`${CHECKBOX} mt-0.5`} checked={!skipped.has(index)} disabled={busy || outdated}
                    onChange={event => {
                      const next = new Set(skipped)
                      if (event.target.checked) next.delete(index)
                      else next.add(index)
                      setSkipped(next)
                    }}
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{item.text}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {outdated && <p role="alert" className={TEXT}>{t('outdated')}</p>}
      {failed && !outdated && <p role="alert" className={TEXT}>{t('addFailed')}</p>}
      <div className="flex flex-wrap gap-2">
        {suggestions.length > 0 && (
          <button type="button" className={BUTTON} disabled={busy || outdated || data.conflict || !chosen.length} onClick={() => void add()}>
            {t('add')}
          </button>
        )}
        <button type="button" className={BUTTON} disabled={busy} onClick={dismiss}>{t(suggestions.length ? 'dismiss' : 'close')}</button>
      </div>
    </>
  )
}

export function ResearchExpansionPanel({ data }: { data: ResearchMapData }) {
  const t = useTranslations('researchMap.expansion')
  const expansion = useResearchMapStore(state => state.expansion)
  const cancel = useResearchMapStore(state => state.cancelExpansion)
  const dismiss = useResearchMapStore(state => state.dismissExpansion)
  // 別的筆記庫或別份工作稿的建議不顯示。
  if (!expansion || expansion.target.workspaceId !== data.workspace.id || expansion.target.vaultIdentity !== data.scope.vaultIdentity) {
    return null
  }
  const { outcome, target } = expansion
  const loadDiagnostic = (id: string): Promise<ResearchDiagnostic | null> => loadResearchDiagnostic(data.scope, id)
  return (
    <section aria-label={t('title')} className="flex flex-col gap-2">
      <SectionLabel as="h2" underline>{t('title')}</SectionLabel>
      <p className={`${TEXT} [overflow-wrap:anywhere]`}>{t('question', { name: target.question })}</p>
      {outcome.status === 'running' ? (
        <>
          <p role="status" className={NOTICE}>{t('running')}</p>
          <button type="button" className={`${BUTTON} self-start`} onClick={cancel}>{t('cancel')}</button>
        </>
      ) : outcome.status === 'ready' ? (
        <>
          <p className={NOTICE}>{t('model', { ...outcome.model })}</p>
          <Suggestions key={outcome.requestId} data={data} expansion={expansion} suggestions={outcome.suggestions} />
        </>
      ) : (
        <>
          <p role="status" className={TEXT}>{t(`state.${stateOf(outcome)}`)}</p>
          <p className={NOTICE}>{t('charged')}</p>
          {outcome.reason === 'invalid-output' && <ModelDiagnostic key={outcome.requestId} load={() => loadDiagnostic(outcome.requestId)} />}
          <button type="button" className={`${BUTTON} self-start`} onClick={dismiss}>{t('close')}</button>
        </>
      )}
    </section>
  )
}
