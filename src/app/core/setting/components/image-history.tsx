'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { History, Trash2 } from 'lucide-react'
import { confirm } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { LocalImage } from '@/components/local-image'
import { imageHistory, updateImageHistory, type ImageRecord } from '@/lib/ai/image-library'
import { getWorkspacePath } from '@/lib/workspace'
import { convertImageByWorkspace } from '@/lib/utils'
import { isSafeWorkspaceFile } from '@/lib/sync/static-asset-sync-queue'
import useSettingStore from '@/stores/setting'

export function ImageHistory({ onPick, onReuse, initialPath }: {
  onPick?: (image: ImageRecord) => void
  onReuse?: (image: ImageRecord) => void
  initialPath?: string
}) {
  const t = useTranslations('settings.imageGeneration')
  const workspace = useSettingStore(state => state.workspacePath)
  const [entries, setEntries] = useState<ImageRecord[]>([])
  const [limit, setLimit] = useState(8)
  useEffect(() => {
    let disposed = false
    void getWorkspacePath().then(imageHistory).then(items => {
      if (!disposed) setEntries(initialPath ? items.filter(item => item.imagePath === initialPath) : items)
    }).catch(() => toast.error(t('historyFailed')))
    return () => { disposed = true }
  }, [workspace, initialPath, t])

  async function remove(path?: string) {
    const root = await getWorkspacePath()
    if (!await confirm(t('clearConfirm'), { title: t('recent') })) return
    const filter = (items: ImageRecord[]) => path ? items.filter(item => item.imagePath !== path) : []
    try {
      await updateImageHistory(root, filter)
      setEntries(filter)
    } catch { toast.error(t('historyFailed')) }
  }

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2"><History className="size-4" />{t('recent')}</span>
        {!!entries.length && !initialPath && <Button size="xs" variant="ghost" onClick={() => void remove()}>{t('clear')}</Button>}
      </div>
      {!entries.length && <p className="text-xs text-muted-foreground">{t('emptyHistory')}</p>}
      {entries.slice(0, limit).map(item => (
        <div key={item.imagePath} className="flex min-w-0 gap-3 border-t pt-3">
          <HistoryThumbnail image={item} />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate text-xs text-muted-foreground">{item.model} · {item.width} × {item.height} · {new Date(item.time).toLocaleDateString()}</p>
            <details className="text-xs">
              <summary className="cursor-pointer truncate">{item.prompt}</summary>
              <p className="whitespace-pre-wrap break-words py-2">{item.effectivePrompt}</p>
              <p className="text-muted-foreground">{[item.options.quality, item.options.style, item.options.resolution, item.options.format, item.options.background]
                .filter(value => value !== 'auto').map(value => t.has('values.' + value) ? t('values.' + value) : value).join(' · ')}</p>
            </details>
            <div className="flex flex-wrap gap-1">
              {onPick && <Button variant="outline" size="xs" onClick={() => onPick(item)}>{t('pick')}</Button>}
              {onReuse && <Button variant="ghost" size="xs" onClick={() => onReuse(item)}>{t('reuse')}</Button>}
              <Button variant="ghost" size="icon-xs" aria-label={t('remove')} onClick={() => void remove(item.imagePath)}><Trash2 /></Button>
            </div>
          </div>
        </div>
      ))}
      {entries.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 8)}>{t('more')}</Button>}
    </div>
  )
}

function HistoryThumbnail({ image }: { image: ImageRecord }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let active = true
    void isSafeWorkspaceFile(image.imagePath).then(async safe => {
      if (!safe) return
      const src = await convertImageByWorkspace(image.imagePath)
      if (active) setUrl(src)
    }).catch(() => undefined)
    return () => { active = false }
  }, [image.imagePath])
  return <div className="relative size-16 shrink-0 overflow-hidden rounded-md bg-muted">
    {url && <LocalImage fill unoptimized src={url} alt={image.prompt} className="object-contain" />}
  </div>
}
