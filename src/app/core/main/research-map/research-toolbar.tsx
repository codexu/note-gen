'use client'

// Fork（almanac ALMNC-96.4）：研究工作稿層級的控制項——版本選單、匯出入、儲存狀態。對節點的動作在 research-node-actions。
import { useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { NEW_WORKSPACE, type ResearchMapData } from '@/lib/research-map/load'
import { researchDraftKey, useResearchMapStore, type ResearchDraft } from '@/stores/research-map'
import type { ResearchBackup } from './research-backup'
import { ResearchConfirm } from './research-confirm'
import { BUTTON, FIELD, NOTICE, TEXT } from './research-ui'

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
      <ResearchConfirm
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
  const t = useTranslations('researchMap.toolbar')
  const draft = useResearchMapStore(state => state.drafts[researchDraftKey(data.scope, data.workspace.mocId)])
  const group = useRef<HTMLDivElement>(null)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WorkspacePicker data={data} locked={Boolean(draft)} />
        <div ref={group} role="group" aria-label={t('draftLabel')} tabIndex={-1} className="ml-auto flex flex-wrap gap-1 outline-none">
          <button
            type="button" className={BUTTON} disabled={backup.busy || (data.workspaceId === null && !draft)}
            onClick={() => void backup.exportDraft(data.workspace, Boolean(draft))}
          >
            {t('export')}
          </button>
          <button type="button" className={BUTTON} disabled={backup.busy || Boolean(draft)} onClick={() => void backup.startImport()}>{t('import')}</button>
        </div>
      </div>
      {data.conflict && <p className={NOTICE}>{t('readonly')}</p>}
      <SaveStatus draft={draft} onClosed={() => group.current?.focus()} />
    </div>
  )
}
