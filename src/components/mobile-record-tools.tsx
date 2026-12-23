'use client'

import { mobileHaptic } from '@/lib/mobile-haptics'
import { useState } from 'react'
import { SimpleMobileTool } from '@/components/simple-mobile-tool'
import emitter from '@/lib/emitter'
import { exists, writeTextFile } from '@tauri-apps/plugin-fs'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import { useRouter } from 'next/navigation'
import { toast } from '@/hooks/use-toast'
import { useTranslations } from 'next-intl'
import { Separator } from '@/components/ui/separator'
import useRecordingStore from '@/stores/recording'
import { prepareActiveEditorDeactivationDurably } from '@/lib/editor-deactivation'

interface MobileRecordToolsProps {
  onClose?: () => void
  onOrganize?: () => void
  onOpenForm?: (id: 'text' | 'link' | 'todo') => void
}

export function MobileRecordTools({ onClose, onOrganize, onOpenForm }: MobileRecordToolsProps) {
  const router = useRouter()
  const t = useTranslations()
  const { loadFileTree, setActiveFilePath } = useArticleStore()
  const { isRecording, isStarting } = useRecordingStore()
  const [creating, setCreating] = useState(false)

  const recordTools = [
    { id: 'text' },
    { id: 'recording' },
    { id: 'camera' },
    { id: 'image' },
    { id: 'file' },
    { id: 'audio' },
    { id: 'link' },
    { id: 'todo' },
  ]

  const createQuickWriteFile = async () => {
    let index = 0
    let fileName = 'untitled.md'

    while (true) {
      const pathOptions = await getFilePathOptions(fileName)
      const fileExists = pathOptions.baseDir
        ? await exists(pathOptions.path, { baseDir: pathOptions.baseDir })
        : await exists(pathOptions.path)
      if (!fileExists) break

      index += 1
      fileName = `untitled-${index}.md`
    }

    const pathOptions = await getFilePathOptions(fileName)
    if (pathOptions.baseDir) {
      await writeTextFile(pathOptions.path, '', { baseDir: pathOptions.baseDir })
    } else {
      await writeTextFile(pathOptions.path, '')
    }

    return fileName
  }

  const handleQuickWrite = async () => {
    try {
      if (!await prepareActiveEditorDeactivationDurably(
        useArticleStore.getState().activeFilePath,
      )) {
        return
      }
      const fileName = await createQuickWriteFile()
      await loadFileTree()
      await setActiveFilePath(
        fileName,
        true,
        { deactivationAlreadyPrepared: true },
      )
      router.replace('/mobile/writing')
      onClose?.()
    } catch {
      toast({
        title: t('common.error'),
        description: t('common.error'),
        variant: 'destructive',
      })
    }
  }

  const handleToolClick = async (toolId: string) => {
    if (creating) return
    mobileHaptic('selection')
    if (toolId === 'write') {
      setCreating(true)
      try {
        await handleQuickWrite()
      } finally {
        setCreating(false)
      }
      return
    }

    if (toolId === 'organize') {
      onOrganize?.()
      return
    }

    if (onOpenForm && (toolId === 'text' || toolId === 'todo' || toolId === 'link')) {
      onOpenForm(toolId)
      return
    }

    // Native file pickers must run synchronously within the tap.
    emitter.emit(`toolbar-shortcut-${toolId}`, undefined)
    // 点击后关闭弹窗
    if (onClose) {
      onClose()
    }
  }

  return (
    <div className="flex w-full flex-col gap-2 px-1" aria-busy={creating}>
      <div className="grid w-full grid-cols-2 gap-1.5 sm:grid-cols-4">
        {recordTools.map((tool) => (
          <SimpleMobileTool
            key={tool.id}
            toolId={tool.id}
            onToolClick={handleToolClick}
            active={tool.id === 'recording' && (isStarting || isRecording)}
            label={tool.id === 'recording' && (isStarting || isRecording) ? t(isStarting ? 'recording.openingMic' : 'recording.recording') : undefined}
          />
        ))}
      </div>
      <Separator />
      <div className="grid grid-cols-2 gap-1.5">
        <SimpleMobileTool
          toolId="write"
          label={t('article.file.toolbar.newArticle')}
          onToolClick={handleToolClick}
        />
        <SimpleMobileTool
          toolId="organize"
          label={t('record.mark.toolbar.organizeNotes')}
          onToolClick={handleToolClick}
        />
      </div>
    </div>
  )
}
