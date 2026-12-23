'use client'

import { TooltipButton } from "@/components/tooltip-button"
import { FilePlus } from "lucide-react"
import { useTranslations } from 'next-intl'
import { open } from '@tauri-apps/plugin-dialog';
import { platform } from '@tauri-apps/plugin-os'
import useMarkStore from "@/stores/mark";
import { insertMark } from "@/db/marks";
import { useEffect, useRef } from 'react'
import emitter from '@/lib/emitter'
import { v4 as uuid } from 'uuid'
import { toast } from '@/hooks/use-toast'
import { useRecordCompletion } from './use-record-completion'
import { getDefaultRecordSaveTagId } from '@/lib/record-save-target'
import {
  DocumentParseError,
  getDocumentFileName,
  getDocumentParseMessageKey,
  parseLocalDocument,
} from '@/lib/document-parser'

export function ControlFile({ shortcut }: { shortcut?: string }) {
  const t = useTranslations();
  const { addQueue, setQueue, removeQueue } = useMarkStore()
  const completeRecord = useRecordCompletion()

  const picking = useRef(false)

  useEffect(() => {
    const handleSelectFile = () => { void selectFile() }
    emitter.on('toolbar-shortcut-file', handleSelectFile)
    return () => emitter.off('toolbar-shortcut-file', handleSelectFile)
  })

  function showImportError(error: unknown) {
    const description = error instanceof DocumentParseError
      ? t(`record.capture.${getDocumentParseMessageKey(error.code)}`)
      : error instanceof Error ? error.message : String(error)
    toast({ title: t('common.error'), description, variant: 'destructive' })
  }

  async function selectFile() {
    if (picking.current) return
    picking.current = true
    try {
      const os = platform()
      if (os !== 'android' && os !== 'ios') {
        const file = await open({ multiple: false, directory: false })
        if (file) await readFileByPath(file, null)
        return
      }
      const { pickMobileFiles } = await import('@/app/mobile/transfer/import-items')
      await pickMobileFiles()
    } catch (error) {
      showImportError(error)
    } finally {
      picking.current = false
    }
  }

  async function readFileByPath(path: string, name: string | null) {
    const tagId = await getDefaultRecordSaveTagId()
    const fileName = name || getDocumentFileName(path)
    const desc = fileName
    let content = ''
    const queueId = uuid()

    try {
      addQueue({ queueId, tagId, progress: t('record.mark.progress.cacheFile'), type: 'file', startTime: Date.now() })
      content = (await parseLocalDocument(path, fileName)).markdown
      setQueue(queueId, { progress: t('record.mark.progress.save') })
    } catch (error) {
      console.error('Document parsing failed:', error)
      const code = error instanceof DocumentParseError ? error.code : 'PARSE_FAILED'
      toast({
        title: t('record.capture.fileUnsupportedSaved'),
        description: t(`record.capture.${getDocumentParseMessageKey(code)}`),
      })
    } finally {
      removeQueue(queueId)
    }

    const result = await insertMark({ tagId, type: 'file', desc, content, url: path })
    await completeRecord({ markId: Number(result.lastInsertId || 0) || null, tagId, typeLabel: t('record.mark.type.file') })
  }

  return (
    <TooltipButton shortcut={shortcut} icon={<FilePlus />} tooltipText={t('record.mark.type.file')} onClick={selectFile} />
  )
}
