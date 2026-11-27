'use client'

// Fork（almanac ALMNC-96.7／P07）：確認過傳送範圍之後的「準備研究」面板。開始前顯示實際會用的回答模型（編輯器模型）；
// 公開研究另外顯示搜尋用的主模型與可能的搜尋方式。這裡只讀設定，按下按鈕才交給研究執行層。
import { useEffect, useId, useState } from 'react'
import { useTranslations } from 'next-intl'
import { SectionLabel } from '@/components/v3/section-label'
import { countCharacters } from '@/lib/research-map/freeze'
import type { ResearchMapData } from '@/lib/research-map/load'
import type { ResearchSetup } from '@/lib/research-map/runtime'
import type { SearchLayer } from '@/lib/research-map/source-adapter'
import type { FrozenResearchInput, ResearchModelCheck, ResearchModelInfo } from '@/lib/research-map/types'
import { researchDraftKey, useResearchMapStore } from '@/stores/research-map'
import { refusalKey, type ResearchRefusalKey } from './research-refusal'
import { BUTTON, CHECKBOX, NOTICE, TEXT } from './research-ui'

type Mode = FrozenResearchInput['mode']
type PublicSetup = NonNullable<ResearchSetup['publicWeb']>

const HEADING = 'text-ui-compact font-semibold leading-5 text-ink'

function Group({ title, children }: { title: string, children: React.ReactNode }) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1 rounded-(--r) border border-line-soft p-2">
      <p id={id} className={HEADING}>{title}</p>
      {children}
    </div>
  )
}

function ModelName({ model, missing }: { model: ResearchModelInfo | null, missing: string }) {
  const t = useTranslations('researchMap.start')
  return <p className={`${TEXT} [overflow-wrap:anywhere]`}>{model ? t('model', { ...model }) : missing}</p>
}

function SearchSetup({ setup }: { setup: PublicSetup }) {
  const t = useTranslations('researchMap.start')
  const describe = (layer: SearchLayer) => layer.kind === 'native' ? t('layer.native', { model: layer.model })
    : layer.kind === 'third-party' ? t('layer.third-party', { providers: layer.providers.join('、') }) : t('layer.basic')
  return (
    <Group title={t('searchModel')}>
      <ModelName model={setup.searchModel} missing={t('noSearchModel')} />
      {setup.search.available && (
        <>
          <p className={NOTICE}>{t('layers')}</p>
          <ul aria-label={t('layers')} className="flex list-disc flex-col pl-4">
            {setup.search.layers.map(layer => <li key={layer.kind} className={NOTICE}>{describe(layer)}</li>)}
          </ul>
          <p className={NOTICE}>{t('fallback')}</p>
          <p className={NOTICE}>{t('publicSends')}</p>
        </>
      )}
    </Group>
  )
}

/** 回答模型這一關過不了時要說的話。 */
function useModelProblem(check: ResearchModelCheck | undefined): string | null {
  const t = useTranslations('researchMap.start')
  if (!check || check.ok) return null
  return check.reason === 'model-unavailable'
    ? t('noAnswerModel') : t('tooLarge', { estimated: check.estimatedTokens, budget: check.budgetTokens })
}

function Prepare({ data, frozen }: { data: ResearchMapData, frozen: FrozenResearchInput }) {
  const t = useTranslations('researchMap.start')
  const refused = useTranslations('researchMap.runs.refused')
  const startResearch = useResearchMapStore(state => state.startFrozenResearch)
  const startExpansion = useResearchMapStore(state => state.startExpansion)
  const setFrozenInput = useResearchMapStore(state => state.setFrozenInput)
  const expanding = useResearchMapStore(state => state.expansion?.outcome.status === 'running')
  // 工作稿還有沒存好的修改時，資料庫裡是舊版本。
  const unsaved = useResearchMapStore(state => Boolean(state.drafts[researchDraftKey(data.scope, data.workspace.mocId)]))
  const [mode, setMode] = useState<Mode>('selected')
  const [setup, setSetup] = useState<ResearchSetup | 'failed' | null>(null)
  const [failure, setFailure] = useState<ResearchRefusalKey | null>(null)
  const [busy, setBusy] = useState(false)
  const modeName = useId()

  useEffect(() => {
    let cancelled = false
    setSetup(null)
    import('@/lib/research-map/runtime').then(api => api.describeResearchSetup(frozen)).then(
      value => { if (!cancelled) setSetup(value) },
      error => {
        console.warn('[research-map] read research setup failed:', error)
        if (!cancelled) setSetup('failed')
      },
    )
    return () => { cancelled = true }
  }, [frozen])

  const loaded = setup === 'failed' ? null : setup
  const publicWeb = loaded?.publicWeb
  const check = mode === 'public-web' ? publicWeb?.answer : loaded?.selected
  const problem = useModelProblem(check)
  const searchBlocked = mode === 'public-web' && publicWeb !== undefined && !publicWeb.search.available
  const locked = busy || expanding || unsaved || data.conflict
  const act = async (action: () => Promise<Parameters<typeof refusalKey>[0]>) => {
    setBusy(true)
    setFailure(null)
    const reason = await action()
    // 成功或確認內容用掉時這個元件會卸下；還在的話才顯示原因。
    setFailure(reason === null ? null : refusalKey(reason))
    setBusy(false)
  }

  return (
    <section aria-label={t('title')} className="flex flex-col gap-2">
      <SectionLabel as="h2" underline>{t('title')}</SectionLabel>
      <p className={`${TEXT} [overflow-wrap:anywhere]`}>{t('question', { name: frozen.question })}</p>
      {frozen.materials.length === 0 ? <p className={NOTICE}>{t('noMaterials')}</p> : (
        <>
          <p className={NOTICE}>{t('materials', { count: frozen.materials.length, total: countCharacters(frozen.frozenText) })}</p>
          <ul aria-label={t('materialList')} className="flex list-disc flex-col pl-4">
            {/* 凍結內文的第一行是筆記名稱。 */}
            {frozen.materials.map(material => (
              <li key={material.ref} className={`${TEXT} [overflow-wrap:anywhere]`}>{material.excerpt?.split('\n', 1)[0]}</li>
            ))}
          </ul>
        </>
      )}
      <fieldset className="flex flex-col gap-1">
        <legend className={NOTICE}>{t('modeLabel')}</legend>
        {(['selected', 'public-web'] as const).map(value => (
          <label key={value} className={`${TEXT} flex items-center gap-2`}>
            <input
              type="radio" name={modeName} className={CHECKBOX} checked={mode === value} disabled={value === 'public-web' && !publicWeb}
              onChange={() => { setMode(value); setFailure(null) }}
            />
            <span>{t(value === 'selected' ? 'modeSelected' : 'modePublic')}</span>
          </label>
        ))}
        {loaded && !publicWeb && <p className={NOTICE}>{t('publicDisabled')}</p>}
      </fieldset>
      {setup === null && <p role="status" className={NOTICE}>{t('loading')}</p>}
      {setup === 'failed' && <p role="alert" className={TEXT}>{t('checkFailed')}</p>}
      {mode === 'public-web' && publicWeb && <SearchSetup setup={publicWeb} />}
      {check && (
        <Group title={t('answerModel')}>
          <ModelName model={'model' in check ? check.model : null} missing={t('noAnswerModel')} />
          {check.ok && <p className={NOTICE}>{t('size', { estimated: check.estimatedTokens, budget: check.budgetTokens })}</p>}
          <p className={NOTICE}>{t('roleNote')}</p>
        </Group>
      )}
      {searchBlocked && <p role="alert" className={TEXT}>{t('searchUnavailable')}</p>}
      {problem && <p role="alert" className={TEXT}>{problem}</p>}
      <p className={NOTICE}>{t('budget')}</p>
      {unsaved && <p className={NOTICE}>{t('unsaved')}</p>}
      {failure && <p role="alert" className={TEXT}>{refused(failure)}</p>}
      <div className="flex flex-wrap gap-2">
        <button
          type="button" className={BUTTON} disabled={locked || !check?.ok || searchBlocked}
          onClick={() => void act(() => startResearch(mode))}
        >
          {t('start')}
        </button>
        {/* 子題建議不搜尋網路，只看「只用已選資料」那一份檢查。 */}
        <button type="button" className={BUTTON} disabled={locked || !loaded?.selected.ok} onClick={() => void act(startExpansion)}>
          {t('suggest')}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => setFrozenInput(null)}>{t('discard')}</button>
      </div>
    </section>
  )
}

export function ResearchStartPanel({ data }: { data: ResearchMapData }) {
  const frozen = useResearchMapStore(state => state.frozenInput)
  const refused = useTranslations('researchMap.runs.refused')
  // 確認內容被用掉的拒絕（例如次數用完）會讓表單消失，原因要留在外面。
  const spent = useResearchMapStore(state => state.spentRefusal)
  const current = frozen && frozen.workspaceId === data.workspace.id && frozen.scope.vaultIdentity === data.scope.vaultIdentity ? frozen : null
  if (current) return <Prepare key={current.requestId} data={data} frozen={current} />
  return spent ? <p role="alert" className={TEXT}>{refused(refusalKey(spent))}</p> : null
}
