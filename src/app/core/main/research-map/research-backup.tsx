'use client'

// Fork（almanac ALMNC-96.4／P04 AC3）：匯出與匯入備份的畫面。兩者都只由按鈕觸發；
// 匯入一定先預覽，使用者按確認才寫研究資料庫，永遠不寫正式筆記、不啟動研究。
// 掛在頁面層：匯入後重新載入大綱時，結果訊息不能跟著消失。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { applyResearchImport, exportResearchDraft, readResearchImport, type ResearchImportRead, type ResearchImportReview } from '@/lib/research-map/backup'
import type { ResearchWorkspace } from '@/lib/research-map/types'
import { researchDraftKey, useResearchMapStore } from '@/stores/research-map'
import { BUTTON, CHECKBOX, NOTICE, TEXT } from './research-ui'

type Opened = Exclude<ResearchImportRead, { status: 'cancelled' }>

export interface ResearchBackup {
  busy: boolean
  exportDraft: (workspace: ResearchWorkspace, unsaved: boolean) => Promise<void>
  startImport: () => Promise<void>
  /** 結果訊息與匯入預覽視窗。 */
  content: ReactNode
}

function List({ label, items }: { label: string, items: string[] }) {
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <p className={`${TEXT} font-semibold`}>{label}</p>
      <ul aria-label={label} className={`${TEXT} flex max-h-32 flex-col gap-1 overflow-y-auto`}>
        {items.map((item, index) => <li key={index} className="[overflow-wrap:anywhere]">{item}</li>)}
      </ul>
    </div>
  )
}

const REFERENCE_SUFFIX = { missing: 'Missing', changed: 'Changed', unreadable: 'Unreadable' } as const

function ImportPreview({ review, rebind, onRebind }: { review: ResearchImportReview, rebind: boolean, onRebind: (value: boolean) => void }) {
  const t = useTranslations('researchMap.backup')
  const mocId = useResearchMapStore(state => state.mocId)
  const { preview, mocName, references, unbound } = review
  return (
    <>
      <p className={TEXT}>{t('counts', preview.counts)}</p>
      <p className={`${TEXT} [overflow-wrap:anywhere]`}>
        {preview.mocId === mocId ? t('sameDomain') : mocName === null ? t('unknownDomain') : t('otherDomain', { name: mocName })}
      </p>
      <List
        label={t('references')}
        items={references.map(item => t(`reference.${item.kind}${REFERENCE_SUFFIX[item.problem]}`, { id: item.id }))}
      />
      {/* 有確定對不上的才會匯成唯讀；只是現在讀不到的，下次啟動再比（P06）。 */}
      {references.length > 0 && (
        <p className={TEXT}>{t(references.some(item => item.problem !== 'unreadable') ? 'willBeReadonly' : 'willRecheck')}</p>
      )}
      <List label={t('unbound')} items={unbound.map(item => item.text)} />
      <p className={NOTICE}>{t('inert')}</p>
      {preview.foreign && (
        <div className="flex flex-col gap-2">
          <p className={`${TEXT} [overflow-wrap:anywhere]`}>{t('foreign', { source: preview.sourceScope.vaultIdentity })}</p>
          <label className={`${TEXT} flex items-center gap-2`}>
            <input type="checkbox" className={CHECKBOX} aria-label={t('rebind')} checked={rebind} onChange={event => onRebind(event.target.checked)} />
            <span>{t('rebind')}</span>
          </label>
        </div>
      )}
    </>
  )
}

export function useResearchBackup(): ResearchBackup {
  const t = useTranslations('researchMap.backup')
  const [busy, setBusy] = useState(false)
  const [messages, setMessages] = useState<string[]>([])
  const [opened, setOpened] = useState<Opened | null>(null)
  const [rebind, setRebind] = useState(false)
  const [importFailed, setImportFailed] = useState(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const run = async (operation: () => Promise<void>) => {
    setBusy(true)
    try {
      await operation()
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const exportDraft: ResearchBackup['exportDraft'] = (workspace, unsaved) => run(async () => {
    setMessages([])
    try {
      const result = await exportResearchDraft(workspace, unsaved)
      if (result.status === 'saved') setMessages([t('exported', { path: result.path }), ...(result.draftOnly ? [t('draftOnly')] : [])])
    } catch (error) {
      console.warn('[research-map] export failed:', error)
      setMessages([t('exportFailed')])
    }
  })

  const startImport = () => run(async () => {
    setMessages([])
    returnFocus.current = document.activeElement as HTMLElement | null
    try {
      const result = await readResearchImport()
      if (result.status === 'cancelled') return
      setRebind(false)
      setImportFailed(false)
      setOpened(result)
    } catch (error) {
      console.warn('[research-map] import preview failed:', error)
      setMessages([t('failed')])
    }
  })

  const confirmImport = (review: ResearchImportReview) => run(async () => {
    setImportFailed(false)
    let imported: ResearchWorkspace
    try {
      imported = await applyResearchImport(review, { rebind })
    } catch (error) {
      console.warn('[research-map] import failed:', error)
      setImportFailed(true)
      return
    }
    setOpened(null)
    const { view, mocId, load } = useResearchMapStore.getState()
    if (imported.mocId !== mocId || view.status !== 'ready') {
      setMessages([review.mocName === null ? t('importedUnknown') : t('importedElsewhere', { name: review.mocName })])
      return
    }
    setMessages([t('imported')])
    useResearchMapStore.setState(state => ({
      chosen: { ...state.chosen, [researchDraftKey(view.data.scope, imported.mocId)]: imported.id }, selectedId: null,
    }))
    await load()
  })

  const content = (
    <>
      {/* 一直掛著，訊息換掉時讀屏軟體才會唸出來；頁面的 status 區另有其一，這裡不重複宣告 role。 */}
      <div aria-live="polite" className="flex flex-col gap-1">
        {messages.map(message => <p key={message} className={`${TEXT} [overflow-wrap:anywhere]`}>{message}</p>)}
      </div>
      {opened && (
        <Dialog open onOpenChange={open => { if (!open) setOpened(null) }}>
          <DialogContent
            showCloseButton={false}
            className="max-h-[85vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:min-w-0"
            onCloseAutoFocus={event => {
              event.preventDefault()
              // 匯入成功後大綱重新載入，原本的按鈕可能已經不在。
              if (returnFocus.current?.isConnected) returnFocus.current.focus()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('importTitle')}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">{t('file', { name: opened.fileName })}</DialogDescription>
            </DialogHeader>
            {opened.status === 'rejected' ? (
              <>
                <p className={TEXT}>{t(`rejected.${opened.reason}`)}</p>
                <p className={NOTICE}>{t('untouched')}</p>
              </>
            ) : <ImportPreview review={opened} rebind={rebind} onRebind={setRebind} />}
            {importFailed && <p role="alert" className={TEXT}>{t('failed')}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={BUTTON} onClick={() => setOpened(null)}>{opened.status === 'rejected' ? t('close') : t('cancel')}</button>
              {opened.status === 'preview' && (
                <button type="button" className={BUTTON} disabled={busy || (opened.preview.foreign && !rebind)} onClick={() => void confirmImport(opened)}>
                  {t('confirm')}
                </button>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )

  return { busy, exportDraft, startImport, content }
}
