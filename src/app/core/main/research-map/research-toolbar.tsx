'use client'

// Fork（almanac ALMNC-96.4／P04 AC1）：研究圖的編輯工具列、儲存狀態與工作稿版本選單。
// 全部是原生控制項，Tab／Enter／Escape 就能完成編輯。圖形與最終版面等排版定案後另做，這裡只操作文字大綱的選取。
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { NEW_WORKSPACE, type ResearchMapData } from '@/lib/research-map/load'
import type { ResearchNode, ResearchQuestion } from '@/lib/research-map/types'
import { researchDraftKey, useResearchMapStore, type ResearchDraft } from '@/stores/research-map'
import type { ResearchBackup } from './research-backup'
import { BUTTON, FIELD, NOTICE, TEXT } from './research-ui'
import { SourceScopeDialog } from './source-scope-dialog'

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

  useEffect(() => {
    field.current?.focus()
    if (mode === 'rename') field.current?.select()
  }, [mode])

  const excluded = mode === 'move' ? branchOf(data.workspace.questions, target.instanceId) : null
  const parents = excluded ? data.graph.nodes.filter(node => canParent(node) && !excluded.has(node.instanceId)) : []
  const valid = mode === 'move'
    ? value !== target.parentRef && parents.some(node => node.instanceId === value)
    : value.trim().length > 0 && !(mode === 'rename' && value.trim() === target.title)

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
      <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
        <span className={NOTICE}>{label}</span>
        {mode === 'move' ? (
          <select ref={field} className={FIELD} value={value} onChange={event => setValue(event.target.value)}>
            {parents.map(node => (
              <option key={node.instanceId} value={node.instanceId}>{t('form.parentOption', { kind: t(`kind.${node.kind}`), name: node.title })}</option>
            ))}
          </select>
        ) : (
          <input ref={field} className={FIELD} value={value} onChange={event => setValue(event.target.value)} />
        )}
      </label>
      <button type="submit" className={BUTTON} disabled={!valid}>{t(`form.${mode}Submit`)}</button>
      <button type="button" className={BUTTON} onClick={onClose}>{t('form.cancel')}</button>
    </form>
  )
}

function Confirm({ open, title, description, cancel, confirm, onCancel, onConfirm, onClosed }: {
  open: boolean, title: string, description: string, cancel: string, confirm: string
  onCancel: () => void, onConfirm: () => void
  /** 視窗關掉後把焦點放回頁面裡（沒有 Trigger，Radix 不會自己放）。 */
  onClosed: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={next => { if (!next) onCancel() }}>
      <AlertDialogContent onCloseAutoFocus={event => { event.preventDefault(); onClosed() }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirm}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** 存成功就消失；失敗時一直掛著，直到重試成功或使用者放棄。 */
function SaveStatus({ draft, onClosed }: { draft: ResearchDraft | undefined, onClosed: () => void }) {
  const t = useTranslations('researchMap.save')
  const retrySave = useResearchMapStore(state => state.retrySave)
  const discardDraft = useResearchMapStore(state => state.discardDraft)
  const [discarding, setDiscarding] = useState(false)
  if (!draft) return null
  if (draft.failure === null) return <p className={NOTICE}>{t('saving')}</p>
  return (
    <div className="flex flex-col items-start gap-2 rounded-(--r) border border-line p-2">
      <p role="alert" className={TEXT}>{t('unsaved', { reason: t(`reasons.${draft.failure}`) })}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BUTTON} onClick={() => { onClosed(); void retrySave() }}>{t('retry')}</button>
        <button type="button" className={BUTTON} onClick={() => setDiscarding(true)}>{t('discard')}</button>
      </div>
      <Confirm
        open={discarding} title={t('discardTitle')} description={t('discardDescription')} cancel={t('keep')} confirm={t('discardConfirm')}
        onClosed={onClosed} onCancel={() => setDiscarding(false)} onConfirm={() => { setDiscarding(false); void discardDraft() }}
      />
    </div>
  )
}

function WorkspacePicker({ data, locked }: { data: ResearchMapData, locked: boolean }) {
  const t = useTranslations('researchMap.workspaces')
  // App 的 next-intl 沒有設全域 timeZone，useFormatter 會每次丟 ENVIRONMENT_FALLBACK；這裡就用裝置時區。
  const locale = useLocale()
  const chooseWorkspace = useResearchMapStore(state => state.chooseWorkspace)
  const options = data.workspaces.map(item => ({
    value: item.id,
    label: t(item.kind, { time: new Date(item.updatedAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) }),
  }))
  // 沒有自己的可寫稿時（例如只有唯讀的匯入稿），仍要能從 MOC 開一份新的。
  if (data.workspaceId === null || !data.workspaces.some(item => item.kind === 'local')) options.push({ value: NEW_WORKSPACE, label: t('new') })
  if (options.length < 2) return null
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className={NOTICE}>{t('label')}</span>
      <select
        className={`${FIELD} max-w-full`} disabled={locked} value={data.workspaceId ?? NEW_WORKSPACE}
        onChange={event => void chooseWorkspace(event.target.value)}
      >
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  )
}

export function ResearchToolbar({ data, backup }: { data: ResearchMapData, backup: ResearchBackup }) {
  const t = useTranslations('researchMap')
  const selectedId = useResearchMapStore(state => state.selectedId)
  const draft = useResearchMapStore(state => state.drafts[researchDraftKey(data.scope, data.workspace.mocId)])
  const edit = useResearchMapStore(state => state.edit)
  const [form, setForm] = useState<{ mode: Mode, targetId: string } | null>(null)
  const [removing, setRemoving] = useState<ResearchNode | null>(null)
  const [sourcesFor, setSourcesFor] = useState<string | null>(null)
  const group = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  const readOnly = data.conflict
  const selected = data.graph.nodes.find(node => node.instanceId === selectedId)
  const addable = !readOnly && selected !== undefined && canParent(selected)
  const question = !readOnly && selected?.kind === 'question' ? selected : undefined
  const target = form && data.graph.nodes.find(node => node.instanceId === form.targetId)

  const remember = () => { opener.current = document.activeElement as HTMLElement | null }
  /** 關掉表單或視窗後焦點回到原本的按鈕；它不能按了就回到工具列，鍵盤使用者不能掉出這一頁。 */
  const restoreFocus = () => {
    const button = opener.current
    if (button?.isConnected && !(button as HTMLButtonElement).disabled) button.focus()
    else group.current?.focus()
  }
  const closeForm = () => {
    setForm(null)
    restoreFocus()
  }
  const openForm = (mode: Mode) => {
    if (!selected) return
    remember()
    setForm({ mode, targetId: selected.instanceId })
  }

  return (
    <div className="flex flex-col gap-2">
      <WorkspacePicker data={data} locked={Boolean(draft)} />
      <div ref={group} role="group" aria-label={t('toolbar.label')} tabIndex={-1} className="flex flex-wrap gap-1 outline-none">
        <button type="button" className={BUTTON} disabled={!addable} onClick={() => openForm('add')}>{t('toolbar.add')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => openForm('rename')}>{t('toolbar.rename')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => openForm('move')}>{t('toolbar.move')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => { remember(); setRemoving(question ?? null) }}>{t('toolbar.remove')}</button>
        <button type="button" className={BUTTON} disabled={!question} onClick={() => { remember(); setSourcesFor(question?.instanceId ?? null) }}>{t('toolbar.sources')}</button>
        <button
          type="button" className={BUTTON} disabled={backup.busy || (data.workspaceId === null && !draft)}
          onClick={() => void backup.exportDraft(data.workspace, Boolean(draft))}
        >
          {t('toolbar.export')}
        </button>
        <button type="button" className={BUTTON} disabled={backup.busy || Boolean(draft)} onClick={() => void backup.startImport()}>{t('toolbar.import')}</button>
      </div>
      {readOnly ? <p className={NOTICE}>{t('toolbar.readonly')}</p> : !selected && <p className={NOTICE}>{t('toolbar.hint')}</p>}
      {form && target && !readOnly && <EditForm key={`${form.mode}:${form.targetId}`} mode={form.mode} data={data} target={target} onClose={closeForm} />}
      <SaveStatus draft={draft} onClosed={() => group.current?.focus()} />
      <Confirm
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
