'use client'

// Fork（almanac ALMNC-96.4／P04 AC1）：對選定節點的動作（開原筆記、新增子問題、改名、移動、刪除分支、選擇來源、重設位置）。
// 全部是原生控制項，Tab／Enter／Escape 就能完成。選取來自 store，圖和大綱共用同一個。
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useTranslations } from 'next-intl'
import { pinnedPosition } from '@/lib/research-map/layout'
import type { ResearchMapData } from '@/lib/research-map/load'
import type { ResearchNode, ResearchQuestion } from '@/lib/research-map/types'
import { useResearchMapStore } from '@/stores/research-map'
import { ResearchConfirm } from './research-confirm'
import { BUTTON, FIELD, NOTICE, TEXT } from './research-ui'
import { SourceScopeDialog } from './source-scope-dialog'
import { useOpenResearchNote } from './use-open-research-note'

type Mode = 'add' | 'rename' | 'move'

/** 問題可以掛在領域、章節或另一個問題底下。 */
const canParent = (node: ResearchNode) => node.kind !== 'note'

/** 自己和自己的下層：不能當新的上層，刪除時一起刪。 */
function branchOf(questions: readonly ResearchQuestion[], id: string): Set<string> {
  const branch = new Set([id])
  let size: number
  do {
    size = branch.size
    for (const question of questions) if (branch.has(question.parentRef)) branch.add(question.id)
  } while (branch.size !== size)
  return branch
}

/** 折疊中的上層加了東西要展開，不然看起來像沒發生。 */
function expandIfCollapsed(instanceId: string) {
  const { view, viewCollapsed, setCollapsed } = useResearchMapStore.getState()
  if (view.status !== 'ready') return
  const node = view.data.graph.nodes.find(item => item.instanceId === instanceId)
  if (viewCollapsed[instanceId] ?? node?.layout?.collapsed) void setCollapsed(instanceId, false)
}

function EditForm({ mode, data, target, onClose }: { mode: Mode, data: ResearchMapData, target: ResearchNode, onClose: () => void }) {
  const t = useTranslations('researchMap')
  const edit = useResearchMapStore(state => state.edit)
  const [value, setValue] = useState(() => mode === 'rename' ? target.title : mode === 'move' ? target.parentRef ?? '' : '')
  const field = useRef<HTMLInputElement & HTMLSelectElement>(null)
  const blankId = useId()

  useEffect(() => {
    field.current?.focus()
    if (mode === 'rename') field.current?.select()
  }, [mode])

  const excluded = mode === 'move' ? branchOf(data.workspace.questions, target.instanceId) : null
  const parents = excluded ? data.graph.nodes.filter(node => canParent(node) && !excluded.has(node.instanceId)) : []
  // 送出鈕停用時要說得出原因；說明放在 label 外面，才不會變成欄位名稱的一部分。
  const blank = mode !== 'move' && value.trim().length === 0
  const valid = mode === 'move'
    ? value !== target.parentRef && parents.some(node => node.instanceId === value)
    : !blank && !(mode === 'rename' && value.trim() === target.title)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!valid) return
    const parentId = mode === 'move' ? value : target.instanceId
    if (mode === 'add') {
      void edit({ type: 'add', question: { id: `q:${crypto.randomUUID()}`, parentRef: parentId as ResearchQuestion['parentRef'], text: value.trim(), origin: 'manual' } })
    } else if (mode === 'rename') {
      void edit({ type: 'rename', id: target.instanceId, text: value.trim() })
    } else {
      void edit({ type: 'move', id: target.instanceId, parentRef: value as ResearchQuestion['parentRef'] })
    }
    if (mode !== 'rename') expandIfCollapsed(parentId)
    onClose()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // 組字中的 Enter／Escape 是給輸入法的，不能送出或關掉表單。
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter') event.preventDefault()
      return
    }
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }

  const label = t(`form.${mode}Label`)
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={submit} onKeyDown={onKeyDown}>
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
        <label className="flex flex-col gap-1">
          <span className={NOTICE}>{label}</span>
          {mode === 'move' ? (
            <select ref={field} className={FIELD} value={value} onChange={event => setValue(event.target.value)}>
              {parents.map(node => (
                <option key={node.instanceId} value={node.instanceId}>{t('form.parentOption', { kind: t(`kind.${node.kind}`), name: node.title })}</option>
              ))}
            </select>
          ) : (
            <input ref={field} className={FIELD} value={value} aria-describedby={blank ? blankId : undefined} onChange={event => setValue(event.target.value)} />
          )}
        </label>
        {blank && <p id={blankId} className={NOTICE}>{t('form.blank')}</p>}
      </div>
      <button type="submit" className={BUTTON} disabled={!valid}>{t(`form.${mode}Submit`)}</button>
      <button type="button" className={BUTTON} onClick={onClose}>{t('form.cancel')}</button>
    </form>
  )
}

export function ResearchNodeActions({ data }: { data: ResearchMapData }) {
  const t = useTranslations('researchMap')
  const selectedId = useResearchMapStore(state => state.selectedId)
  const edit = useResearchMapStore(state => state.edit)
  const { open, failureOf } = useOpenResearchNote(data.scope)
  const [form, setForm] = useState<{ mode: Mode, targetId: string } | null>(null)
  const [removing, setRemoving] = useState<ResearchNode | null>(null)
  const [sourcesFor, setSourcesFor] = useState<string | null>(null)
  const group = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  const readOnly = data.conflict
  const selected = data.graph.nodes.find(node => node.instanceId === selectedId)
  const addable = !readOnly && selected !== undefined && canParent(selected)
  const question = !readOnly && selected?.kind === 'question' ? selected : undefined
  // 換了選取，原本那個節點的表單就收起來：面板標題和表單不能指著不同的節點。
  const target = !readOnly && form && form.targetId === selectedId ? selected : undefined
  const openFailure = failureOf(selected?.noteId)
  const stored = selected && data.workspace.layout[selected.instanceId]
  const moved = pinnedPosition(stored) !== null

  const remember = () => { opener.current = document.activeElement as HTMLElement | null }
  /** 關掉表單或視窗後焦點回到原本的按鈕；它不能按了就回到動作列，鍵盤使用者不能掉出這一頁。 */
  const restoreFocus = () => {
    const button = opener.current
    if (button?.isConnected && !(button as HTMLButtonElement).disabled) button.focus()
    else group.current?.focus()
  }
  const closeForm = () => {
    setForm(null)
    restoreFocus()
  }
  /** 清掉拖曳寫下的座標、保留折疊狀態；節點回到自動位置。 */
  const resetPosition = () => {
    if (!selected || !stored) return
    // 按鈕按完就消失，焦點先移到動作列。
    group.current?.focus()
    void edit({ type: 'set-layout', id: selected.instanceId, layout: { collapsed: stored.collapsed } })
  }
  const openForm = (mode: Mode) => {
    if (!selected) return
    remember()
    setForm({ mode, targetId: selected.instanceId })
  }

  return (
    <div className="flex flex-col gap-2">
      <div ref={group} role="group" aria-label={t('toolbar.label')} tabIndex={-1} className="flex flex-wrap gap-1 outline-none">
        {selected?.noteId && (
          <button type="button" className={BUTTON} onClick={() => void open(selected.noteId!)}>{t('inspector.openNote')}</button>
        )}
        <button type="button" className={BUTTON} disabled={!addable} onClick={() => openForm('add')}>{t('toolbar.add')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => openForm('rename')}>{t('toolbar.rename')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => openForm('move')}>{t('toolbar.move')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => { remember(); setRemoving(question ?? null) }}>{t('toolbar.remove')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => { remember(); setSourcesFor(question?.instanceId ?? null) }}>{t('toolbar.sources')}</button>
        {moved && <button type="button" className={BUTTON} disabled={readOnly} onClick={resetPosition}>{t('inspector.resetPosition')}</button>}
      </div>
      {openFailure && <p role="alert" className={TEXT}>{t(`open.${openFailure}`)}</p>}
      {form && target && <EditForm key={`${form.mode}:${form.targetId}`} mode={form.mode} data={data} target={target} onClose={closeForm} />}
      <ResearchConfirm
        open={removing !== null}
        title={t('remove.title')}
        description={removing ? t('remove.description', { name: removing.title, count: branchOf(data.workspace.questions, removing.instanceId).size - 1 }) : ''}
        cancel={t('remove.cancel')} confirm={t('remove.confirm')} onClosed={restoreFocus}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) void edit({ type: 'remove', id: removing.instanceId })
          setRemoving(null)
        }}
      />
      {sourcesFor && <SourceScopeDialog data={data} nodeId={sourcesFor} onClose={() => { setSourcesFor(null); restoreFocus() }} />}
    </div>
  )
}
