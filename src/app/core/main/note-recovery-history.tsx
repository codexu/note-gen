'use client'

import { useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { listNoteRecovery, readNoteRecovery, restoreNoteCopy, type NoteRecovery } from '@/lib/sync/note-recovery'
import { useSyncActivity } from '@/stores/sync-activity'

export function NoteRecoveryHistory({ scope, disabled }: { scope: string; disabled: boolean }) {
  const t = useTranslations('syncOverview.activity')
  const locale = useLocale()
  const [entries, setEntries] = useState<NoteRecovery[]>([])
  const [preview, setPreview] = useState<{ file: NoteRecovery; text?: string }>()
  const [limit, setLimit] = useState(10)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const pending = useRef(false)

  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setError(false)
    setBusy(true)
    try { await action() }
    catch { setError(true) }
    finally { pending.current = false; setBusy(false) }
  }

  return <details className="text-xs" onToggle={event => {
    setPreview(undefined)
    if (event.currentTarget.open) void run(async () => {
      setLimit(10)
      setEntries(await listNoteRecovery(scope, 10))
    })
  }}>
    <summary className="cursor-pointer text-muted-foreground">{t('recoveryTitle')}</summary>
    <p className="mt-2 text-muted-foreground">{t('recoveryHint')}</p>
    {!entries.length && !busy && !error && <p className="mt-2">{t('recoveryEmpty')}</p>}
    {error && <p role="alert" className="mt-2 text-destructive dark:text-red-300">{t('recoveryError')}</p>}
    <ol className="mt-2 max-h-64 divide-y overflow-y-auto overscroll-contain" aria-busy={busy}>
      {entries.slice(0, limit).map(file => <li key={file.name} className="py-2">
        <button type="button" className="w-full text-left [overflow-wrap:anywhere] hover:underline" disabled={busy}
          aria-expanded={preview?.file === file} onClick={() => {
            if (preview?.file === file) return setPreview(undefined)
            if (!/\.md$/i.test(file.path)) return setPreview({ file })
            setPreview(undefined)
            void run(async () => {
              const bytes = await readNoteRecovery(file)
              const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
              setPreview({ file, text: text.length > 3000 ? text.slice(0, 3000) + '…' : text })
            })
          }}>
          {file.path}
          <span className="block text-muted-foreground">
            {file.merge && <>{t(({ pending: 'mergePending', confirmed: 'mergeConfirmed', automatic: 'mergeAutomatic', review: 'mergeReview' } as const)[file.merge.status])} · </>}
            {t(file.kind === 'result' ? 'mergeResult' : file.kind === 'base' ? 'baseSnapshot' : file.kind === 'local' ? 'localSnapshot' : 'remoteSnapshot')}
            {' · '}{new Date(file.at).toLocaleString(locale)}
          </span>
        </button>
        {preview?.file === file && <>
          {preview.text !== undefined && <pre className="my-2 max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 select-text">{preview.text || t('emptySnapshot')}</pre>}
          <Button size="sm" variant="outline" disabled={busy || disabled} onClick={() => void run(async () => {
            const path = await restoreNoteCopy(file, t('restoredLabel'))
            if (scope === useSyncActivity.getState().scope) toast({ title: t('copied', { path }) })
          })}>{t('restoreCopy')}</Button>
        </>}
      </li>)}
    </ol>
    {limit < entries.length && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => {
      setEntries(await listNoteRecovery(scope, limit + 10))
      setPreview(undefined)
      setLimit(limit + 10)
    })}>{t('moreCopies')}</Button>}
  </details>
}
