'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Check, Circle, CircleCheck, FileText, Loader2, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { useRecordCompletion } from '@/app/core/main/mark/use-record-completion'
import { workspaceGuard } from '@/app/core/main/file/file-targets'
import { toast } from '@/hooks/use-toast'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { getDefaultRecordSaveTagId } from '@/lib/record-save-target'
import { type ImportBatch, type IncomingItem, useMobileTransfer } from '@/stores/mobile-transfer'
import { canImportNote, finishShare, importNote, importRecord, itemName, noteTitle, prepareShare } from './import-items'

type Outcome = 'failed' | 'saved' | 'duplicate' | 'attachment'
type Row = { outcome: Outcome; name?: string; reason?: 'limit' | 'changed' | 'badText' }

function reasonFor(error: unknown): Row['reason'] {
  const message = error instanceof Error ? error.message : String(error)
  if (message === 'limit' || message.includes('64 MB limit')) return 'limit'
  if (message === 'Workspace changed') return 'changed'
  if (message === 'badText') return 'badText'
}

export function Review({ batch }: { batch: ImportBatch }) {
  const t = useTranslations('mobileTransfer')
  const common = useTranslations('common')
  const complete = useRecordCompletion()
  const [selected, setSelected] = useState(() => new Set(batch.files))
  const [notes, setNotes] = useState(() => batch.directory !== undefined && batch.files.every(canImportNote))
  const [titles, setTitles] = useState(new Map<IncomingItem, string>())
  const [rows, setRows] = useState(new Map<IncomingItem, Row>())
  const [progress, setProgress] = useState<{ index: number; count: number; name: string }>()
  const [closing, setClosing] = useState(false)
  const [stopping, setStopping] = useState(false)
  const stopped = useRef(false)
  const locked = useRef(false)
  const tagId = useRef<number | undefined>(undefined)
  const busy = !!progress || closing
  const remaining = batch.files.filter(item => !rows.has(item) || rows.get(item)?.outcome === 'failed')
  const chosen = remaining.filter(item => selected.has(item))
  const single = chosen.length === 1 ? chosen[0] : undefined
  const allowNotes = chosen.every(canImportNote)
  const saveNotes = notes && allowNotes
  const failed = chosen.length > 0 && chosen.every(item => rows.has(item))
  const done = !remaining.length

  function choose(items: IncomingItem[]) {
    if (locked.current) return
    mobileHaptic('selection')
    if (items.some(item => !canImportNote(item))) setNotes(false)
    setSelected(new Set(items))
  }

  function dequeue() {
    useMobileTransfer.setState(state => ({ queue: state.queue.filter(item => item.key !== batch.key) }))
  }

  async function dismiss() {
    if (locked.current) return
    locked.current = true
    setClosing(true)
    try {
      for (const item of remaining) await finishShare(item, false)
    } catch {
      toast({ title: t('cleanupError'), variant: 'destructive' })
    } finally {
      dequeue()
    }
  }

  async function run() {
    if (locked.current || !chosen.length) return
    locked.current = true
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    stopped.current = false
    setStopping(false)
    const current = workspaceGuard()
    const updated = new Map(rows)
    let lastId: number | undefined
    let saved = 0
    let cleanupFailed = false
    try {
      for (const [index, item] of chosen.entries()) {
        if (stopped.current) break
        setProgress({ index: index + 1, count: chosen.length, name: itemName(item) })
        let keep = false
        try {
          const prepared = await prepareShare(item)
          if (saveNotes) {
            const name = await importNote(prepared, batch, current, titles.get(item))
            updated.set(item, { outcome: 'saved', name })
            saved++
          } else {
            tagId.current ??= await getDefaultRecordSaveTagId()
            const result = await importRecord(prepared, tagId.current, batch.external)
            keep = result.keep
            updated.set(item, { outcome: result.duplicate ? 'duplicate' : result.attachment ? 'attachment' : 'saved' })
            if (!result.duplicate) {
              lastId = result.markId
              saved++
            }
          }
        } catch (error) {
          updated.set(item, { outcome: 'failed', reason: reasonFor(error) })
        }
        // Cleanup and refresh never reclassify a committed insert as a failed import.
        if (updated.get(item)?.outcome !== 'failed') {
          try { await finishShare(item, keep) }
          catch { cleanupFailed = true }
        }
        setRows(new Map(updated))
      }
      const outstanding = chosen.filter(item => !updated.has(item) || updated.get(item)?.outcome === 'failed')
      setSelected(new Set(outstanding))
      const finished = updated.size === batch.files.length && !outstanding.length
        && !Array.from(updated.values()).some(row => row.outcome === 'failed')
      const clean = finished && !batch.skipped && !cleanupFailed && Array.from(updated.values()).every(row => row.outcome === 'saved')
      if (lastId) {
        await complete({ markId: lastId, tagId: tagId.current, background: batch.external || !clean,
          summarizeImport: true })
      }
      if (cleanupFailed) toast({ title: t('cleanupError'), variant: 'destructive' })
      if (saved && (saveNotes || batch.external || !clean)) mobileHaptic('success')
      if (clean) {
        const name = chosen.length === 1 ? updated.get(chosen[0])?.name : undefined
        toast({ title: t('imported', { count: updated.size }), description: name, mobile: true })
        dequeue()
      }
    } finally {
      locked.current = false
      setProgress(undefined)
    }
  }

  return (
    <Drawer open dismissible={!busy} onOpenChange={open => { if (!open) void dismiss() }}>
      <DrawerContent className="mx-auto max-w-lg" aria-describedby={undefined}
        onOpenAutoFocus={event => {
          event.preventDefault()
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        }}>
        <DrawerHeader>
          <DrawerTitle>{t(batch.external ? 'received' : 'importFile')}</DrawerTitle>
          {!done && (
            <div className="mt-3 flex rounded-xl bg-muted p-1" role="group" aria-label={t('destination')}>
              {([false, true] as const).map(value => (
                <button key={String(value)} type="button" aria-pressed={saveNotes === value}
                  disabled={busy || (value && !allowNotes)}
                  className="min-h-11 flex-1 rounded-lg aria-pressed:bg-background aria-pressed:font-medium aria-pressed:shadow-sm disabled:opacity-50"
                  onClick={() => { setNotes(value); mobileHaptic('selection') }}>{t(value ? 'notes' : 'records')}</button>
              ))}
            </div>
          )}
          {!done && <p className="mt-1 truncate text-muted-foreground">
            {saveNotes ? t('directory', { path: batch.directory || '/' }) : t(allowNotes ? 'defaultTag' : 'fileOnly')}
          </p>}
          {batch.skipped > 0 && <p role="alert" className="text-destructive">{t('skipped', { count: batch.skipped })}</p>}
        </DrawerHeader>
        {single && saveNotes && !busy && (
          <label className="mx-4 mb-2 flex min-h-12 shrink-0 items-center gap-2 rounded-xl bg-muted px-3">
            <input type="text" className="min-w-0 flex-1 bg-transparent py-2 text-base" dir="auto"
              value={titles.get(single) ?? noteTitle(single)} placeholder={noteTitle(single)}
              onChange={event => setTitles(new Map(titles).set(single, event.currentTarget.value))}
              aria-label={t('noteName')} enterKeyHint="done" autoComplete="off" autoCorrect="off" spellCheck={false}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
              }} />
            <span className="text-muted-foreground">.md</span>
          </label>
        )}
        {remaining.length > 1 && (
          <div className="flex items-center justify-between px-4">
            <span className="text-muted-foreground">{t('selected', { count: chosen.length })}</span>
            <Button variant="ghost" className="min-h-11" disabled={busy}
              onClick={() => choose(chosen.length === remaining.length ? [] : remaining)}>
              {t(chosen.length === remaining.length ? 'none' : 'all')}
            </Button>
          </div>
        )}
        <div className="mx-4 divide-y">
          {batch.files.map((item, index) => {
            const row = rows.get(item)
            const committed = !!row && row.outcome !== 'failed'
            const checked = selected.has(item)
            return (
              <button key={index} type="button" aria-pressed={committed || checked} disabled={busy || committed}
                className="flex min-h-14 w-full items-center gap-3 py-3 text-left active:bg-muted"
                onClick={() => choose(checked ? chosen.filter(entry => entry !== item) : [...chosen, item])}>
                {committed ? <Check className="size-5 shrink-0" /> : checked
                  ? <CircleCheck className="size-5 shrink-0 text-primary" /> : <Circle className="size-5 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="line-clamp-3 wrap-anywhere text-base whitespace-pre-wrap">
                    {row?.name || item.text?.slice(0, 320) || itemName(item)}
                  </span>
                  {row && <span className={committed ? 'text-muted-foreground' : 'text-destructive'}>{t(row.reason ?? row.outcome)}</span>}
                </span>
                {row?.outcome === 'failed' ? <TriangleAlert className="size-4 shrink-0 text-destructive" />
                  : !item.text && <FileText className="size-4 shrink-0 text-muted-foreground" />}
              </button>
            )
          })}
        </div>
        <DrawerFooter className="pb-[calc(0.75rem+var(--mobile-safe-bottom))]">
          {progress ? (
            <div role="status" className="flex min-h-11 flex-wrap items-center gap-2">
              <progress className="h-1 w-full accent-primary" max={progress.count} value={progress.count > 1 ? progress.index - 1 : undefined}
                aria-label={t('importFile')} />
              <Loader2 className="size-4 shrink-0 animate-spin" />
              <span className="min-w-0 flex-1 truncate">{stopping ? t('stopping') : t('progress', progress)}</span>
              {!stopping && progress.index < progress.count && <Button variant="ghost" onClick={() => { stopped.current = true; setStopping(true) }}>{t('stop')}</Button>}
            </div>
          ) : (
            <div className="flex gap-2">
              <Button className="min-h-11 flex-1" disabled={closing} variant="secondary" onClick={() => void dismiss()}>
                {done || rows.size > 0 ? t('done') : common('cancel')}
              </Button>
              {!done && <Button className="min-h-11 flex-[2]" disabled={!chosen.length || closing} onClick={() => void run()}>
                {t(failed ? 'retryCount' : 'confirm', { count: chosen.length })}
              </Button>}
            </div>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
