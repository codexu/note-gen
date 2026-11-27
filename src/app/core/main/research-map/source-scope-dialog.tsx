'use client'

// Fork（almanac ALMNC-96.4／P04 AC2）：研究來源選取。預覽列出會傳送的完整內容，只有材料標頭改用筆記名稱顯示；
// 超過上限只能縮小範圍或由使用者確認節錄，這裡不會自動截短。確認後只凍結輸入，不呼叫模型或搜尋；
// 要不要送出由「準備研究」面板決定（research-start-panel）。
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { composeFrozenText, countCharacters, excerptOf, freezeResearchInput, RESEARCH_INPUT_CHAR_LIMIT } from '@/lib/research-map/freeze'
import type { ResearchMapData } from '@/lib/research-map/load'
import { loadMaterialCandidates, type MaterialCandidate } from '@/lib/research-map/material-sources'
import type { SelectedMaterial } from '@/lib/research-map/types'
import { useResearchMapStore } from '@/stores/research-map'
import { BUTTON, CHECKBOX, FIELD, NOTICE, TEXT } from './research-ui'

/** 開頭節錄的預設字數。 */
const DEFAULT_EXCERPT = 2_000
const PREVIEW = 'max-h-48 overflow-auto rounded-(--r) border border-line bg-bg p-2 font-sans text-ui-compact leading-5 whitespace-pre-wrap text-ink outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ink'

type Sources = { candidates: MaterialCandidate[], unavailable: string[] }
/** 有鍵＝勾選；值是使用者確認過的節錄，null＝全文。 */
type Selection = Record<string, string | null>
type Failure = 'changed' | 'stale' | 'unsaved' | 'load' | 'failed'

/** 之前存下的選取只在版本沒變時帶回來。 */
function restoreSelection(candidates: MaterialCandidate[], stored: readonly SelectedMaterial[]): Selection {
  return Object.fromEntries(candidates.flatMap(candidate => {
    const match = stored.find(item => item.ref === candidate.ref && item.versionHash === candidate.versionHash)
    return match ? [[candidate.ref, match.excerpt ?? null]] : []
  }))
}

function Excerpt({ candidate, value, onChange, onConfirm }: {
  candidate: MaterialCandidate, value: string, onChange: (value: string) => void, onConfirm: (excerpt: string) => void
}) {
  const t = useTranslations('researchMap.sources')
  const length = Number(value)
  const valid = Number.isInteger(length) && length > 0 && length < countCharacters(candidate.content)
  const excerpt = valid ? excerptOf(candidate.content, length) : ''
  return (
    <div className="flex flex-col items-start gap-2 border-l border-line-soft pl-2">
      <label className="flex items-center gap-2">
        <span className={NOTICE}>{t('excerptLength', { name: candidate.title })}</span>
        <input type="number" min={1} className={`${FIELD} w-28`} value={value} onChange={event => onChange(event.target.value)} />
      </label>
      {valid && <pre role="region" aria-label={t('excerptPreview', { name: candidate.title })} tabIndex={0} className={`${PREVIEW} w-full`}>{excerpt}</pre>}
      <button type="button" className={BUTTON} disabled={!valid} onClick={() => onConfirm(excerpt)}>{t('confirmExcerpt', { name: candidate.title })}</button>
    </div>
  )
}

export function SourceScopeDialog({ data, nodeId, onClose }: { data: ResearchMapData, nodeId: string, onClose: () => void }) {
  const t = useTranslations('researchMap.sources')
  const saveSelectedMaterials = useResearchMapStore(state => state.saveSelectedMaterials)
  const setFrozenInput = useResearchMapStore(state => state.setFrozenInput)
  const [sources, setSources] = useState<Sources | null>(null)
  const [selection, setSelection] = useState<Selection>({})
  const [proposals, setProposals] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState<{ count: number, total: number } | null>(null)

  const question = data.workspace.questions.find(item => item.id === nodeId)?.text ?? ''
  // 同一則筆記可能收錄在多個章節。
  const noteIds = useMemo(() => [...new Set(data.graph.nodes.flatMap(node => node.noteId ? [node.noteId] : []))], [data.graph])
  const [opened] = useState(() => ({ scope: data.scope, noteIds, stored: data.workspace.selectedMaterials }))
  // 使用者看到材料時的目標；只有這個視窗自己存成功才往前移。
  const target = useRef({ vaultIdentity: data.scope.vaultIdentity, workspaceId: data.workspace.id, revision: data.workspace.revision })

  useEffect(() => {
    let cancelled = false
    loadMaterialCandidates(opened.scope, opened.noteIds).then(
      result => {
        if (cancelled) return
        setSources(result)
        setSelection(restoreSelection(result.candidates, opened.stored))
      },
      error => {
        console.warn('[research-map] load materials failed:', error)
        if (!cancelled) setFailure('load')
      },
    )
    return () => { cancelled = true }
  }, [opened])

  const chosen = (sources?.candidates ?? []).filter(candidate => Object.hasOwn(selection, candidate.ref))
  const materials: SelectedMaterial[] = chosen.map(candidate => ({
    ref: candidate.ref, kind: 'note', versionHash: candidate.versionHash, excerpt: selection[candidate.ref] ?? candidate.content,
  }))
  const preview = composeFrozenText(question, materials, (_, index) => chosen[index].title)
  // 字數與上限算的是實際傳送的那份（標頭是 ref），和 freezeResearchInput 的檢查一致。
  const total = countCharacters(composeFrozenText(question, materials))
  const over = total - RESEARCH_INPUT_CHAR_LIMIT
  const deciding = chosen.some(candidate => Object.hasOwn(proposals, candidate.ref))

  /** 範圍一動，之前確認過的輸入就作廢。 */
  const change = (next: Selection) => {
    setSelection(next)
    setConfirmed(null)
    setFailure(null)
    setFrozenInput(null)
  }
  const withoutProposal = (ref: string) => setProposals(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== ref)))
  const toggle = (ref: string, checked: boolean) => {
    withoutProposal(ref)
    change(checked ? { ...selection, [ref]: null } : Object.fromEntries(Object.entries(selection).filter(([key]) => key !== ref)))
  }

  const confirm = async () => {
    setBusy(true)
    setFailure(null)
    try {
      // 列出之後筆記可能又改了：版本不同就不能送使用者沒看過的內容。
      const fresh = await loadMaterialCandidates(opened.scope, opened.noteIds)
      const versions = new Map(fresh.candidates.map(candidate => [candidate.ref, candidate.versionHash]))
      if (chosen.some(candidate => versions.get(candidate.ref) !== candidate.versionHash)) {
        setSources(fresh)
        setSelection({})
        setProposals({})
        setFailure('changed')
        return
      }
      // 工作稿只記節錄；全文不複製進工作稿（備份也就不會帶走整篇筆記）。
      const result = await saveSelectedMaterials(chosen.map(({ ref, versionHash }) => {
        const excerpt = selection[ref]
        return { ref, kind: 'note', versionHash, ...(excerpt === null ? {} : { excerpt }) }
      }), target.current)
      if (result.status === 'unsaved') {
        setFailure('unsaved')
        return
      }
      if (result.status === 'saved') {
        target.current = { ...target.current, revision: result.workspace.revision }
        if (setFrozenInput(freezeResearchInput(result.workspace, nodeId, materials))) {
          setConfirmed({ count: materials.length, total })
          return
        }
      }
      // 筆記庫或工作稿換了：清掉選取，這個視窗不能再確認。
      setSelection({})
      setProposals({})
      setFailure('stale')
    } catch (error) {
      console.warn('[research-map] freeze input failed:', error)
      setFailure('failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[85vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:min-w-0 sm:max-w-2xl"
        onCloseAutoFocus={event => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <p className={`${TEXT} [overflow-wrap:anywhere]`}>{t('question', { name: question })}</p>
        {!sources && failure !== 'load' && <p role="status" className={NOTICE}>{t('loading')}</p>}
        {sources && sources.candidates.length === 0 && <p className={NOTICE}>{t('empty')}</p>}
        {sources && sources.unavailable.length > 0 && <p className={NOTICE}>{t('unavailable', { count: sources.unavailable.length })}</p>}
        <ul className="flex flex-col gap-2">
          {sources?.candidates.map(candidate => {
            const excerpt = selection[candidate.ref]
            const checked = excerpt !== undefined
            const proposal = proposals[candidate.ref]
            return (
              <li key={candidate.ref} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <label className={`${TEXT} flex min-w-0 items-center gap-2`}>
                    <input type="checkbox" className={CHECKBOX} aria-label={candidate.title} checked={checked} disabled={busy || failure === 'stale'} onChange={event => toggle(candidate.ref, event.target.checked)} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{candidate.title}</span>
                  </label>
                  <span className={NOTICE}>{t('size', { length: countCharacters(candidate.content) })}</span>
                  {checked && excerpt === null && proposal === undefined && over > 0 && (
                    <button
                      type="button" className={BUTTON}
                      onClick={() => setProposals(current => ({ ...current, [candidate.ref]: String(Math.max(1, Math.min(DEFAULT_EXCERPT, countCharacters(candidate.content) - 1))) }))}
                    >
                      {t('useExcerpt', { name: candidate.title })}
                    </button>
                  )}
                  {checked && excerpt !== null && (
                    <>
                      <span className={NOTICE}>{t('excerpted')}</span>
                      <button type="button" className={BUTTON} onClick={() => change({ ...selection, [candidate.ref]: null })}>{t('cancelExcerpt', { name: candidate.title })}</button>
                    </>
                  )}
                </div>
                {checked && proposal !== undefined && (
                  <Excerpt
                    candidate={candidate} value={proposal}
                    onChange={value => setProposals(current => ({ ...current, [candidate.ref]: value }))}
                    onConfirm={value => {
                      withoutProposal(candidate.ref)
                      change({ ...selection, [candidate.ref]: value })
                    }}
                  />
                )}
              </li>
            )
          })}
        </ul>
        <div className="flex flex-col gap-1">
          <p className={TEXT}>{t('total', { total, limit: RESEARCH_INPUT_CHAR_LIMIT })}</p>
          {over > 0 && <p role="alert" className={TEXT}>{t('oversize', { over })}</p>}
          <pre role="region" aria-label={t('preview')} tabIndex={0} className={PREVIEW}>{preview}</pre>
        </div>
        {failure && <p role="alert" className={TEXT}>{t(`errors.${failure}`)}</p>}
        {confirmed && <p role="status" className={TEXT}>{t('confirmed', confirmed)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BUTTON} onClick={onClose}>{t('close')}</button>
          <button type="button" className={BUTTON} disabled={!sources || busy || over > 0 || deciding || confirmed !== null || failure === 'stale'} onClick={() => void confirm()}>{t('confirm')}</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
