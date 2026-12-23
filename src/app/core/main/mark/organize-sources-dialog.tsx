'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import dayjs from 'dayjs'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { getMarkById, getMarksBySourceIds, getActiveMarksByIds, type Mark } from '@/db/marks'
import { captureWikiWorkspaceGuard } from '@/lib/wiki/context'
import useArticleStore from '@/stores/article'
import useMarkStore from '@/stores/mark'
import { useSidebarStore } from '@/stores/sidebar'
import { createRecordTab, getRecordTabName } from './mark-record-tab'
import { decodeSources, sourceKey } from './organize-sources'

async function loadSources(href: string) {
  const keys = decodeSources(href)
  const [stable, legacy] = await Promise.all([
    getMarksBySourceIds(keys.filter(key => key.startsWith('s:')).map(key => key.slice(2))),
    getActiveMarksByIds(keys.filter(key => /^l:\d+:/.test(key)).map(key => Number(key.split(':')[1]))),
  ])
  const byKey = new Map([...stable, ...legacy].map(record => [sourceKey(record), record]))
  return keys.map(key => byKey.get(key))
}

export function OrganizeSourcesDialog({ href, mobile, close }: { href: string; mobile: boolean; close: () => void }) {
  const t = useTranslations()
  const router = useRouter()
  const [rows, setRows] = useState<(Mark | undefined)[]>()
  const [current] = useState(() => captureWikiWorkspaceGuard())
  const unavailable = t('record.chat.note.sourceUnavailable')

  useEffect(() => {
    let disposed = false
    void loadSources(href).then(records => {
      if (!disposed) setRows(current() ? records : [undefined])
    }).catch(() => { if (!disposed) setRows([undefined]) })
    return () => { disposed = true }
  }, [current, href])

  async function open(record: Mark, index: number) {
    const mark = await getMarkById(record.id).catch(() => undefined)
    if (!current() || !mark || mark.deleted || sourceKey(mark) !== sourceKey(record)) {
      setRows(items => items?.map((item, i) => i === index ? undefined : item))
      return
    }
    close()
    if (mobile) {
      router.replace(`/mobile/record/detail?id=${mark.id}`)
      return
    }
    const article = useArticleStore.getState()
    const tab = createRecordTab(mark, t(`record.mark.type.${mark.type}`))
    await article.addTab(tab)
    if (!current() || useArticleStore.getState().activeTabId !== tab.id) return
    useMarkStore.getState().setActiveMarkId(mark.id)
    await article.setActiveFilePath('')
    if (current()) await useSidebarStore.getState().showCenterPanel()
  }

  return (
    <Dialog open onOpenChange={value => { if (!value) close() }}>
      <DialogContent>
        <DialogTitle>{t('record.chat.note.sources', { count: rows?.length ?? 0 })}</DialogTitle>
        <div className="max-h-[65dvh] divide-y overflow-y-auto">
          {!rows && <Spinner />}
          {rows?.map((record, index) => record ? (
            <button key={index} className="flex w-full flex-col gap-1 rounded-md p-2 text-start hover:bg-accent"
              onClick={() => void open(record, index)}>
              <span className="text-xs text-muted-foreground">{t(`record.mark.type.${record.type}`)} · {dayjs(record.createdAt).format('YYYY-MM-DD HH:mm')}</span>
              <span className="break-all">{getRecordTabName(record, record.url)}</span>
            </button>
          ) : <p key={index} className="p-2 text-muted-foreground">{unavailable}</p>)}
        </div>
      </DialogContent>
    </Dialog>
  )
}
