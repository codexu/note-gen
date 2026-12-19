'use client'

import { useCallback, useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { platform } from '@tauri-apps/plugin-os'
import { checkIsTauri } from '@/lib/check'
import emitter from '@/lib/emitter'
import { toast } from '@/hooks/use-toast'

export function useDocumentMenu() {
  const t = useTranslations('desktopMenu')
  const run = useCallback((action: string) => {
    if (action === 'find' && emitter.all.get('editor-search-trigger')?.length) {
      emitter.emit('editor-search-trigger')
    } else if ((action === 'markdown' || action === 'html' || action === 'json' || action === 'pdf')
      && emitter.all.get('editor-export-requested')?.length) {
      emitter.emit('editor-export-requested', action)
    } else {
      toast({ title: t('noDocument') })
    }
  }, [t])

  useEffect(() => {
    if (!checkIsTauri() || platform() !== 'macos') return
    const unlisten = getCurrentWindow().listen<string>('document-menu-action', ({ payload }) => run(payload))
    return () => { void unlisten.then(dispose => dispose()) }
  }, [run])

  return run
}
