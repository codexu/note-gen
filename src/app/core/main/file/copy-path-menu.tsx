'use client'

import { appDataDir, join } from '@tauri-apps/api/path'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Copy } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { ContextMenuGroup, ContextMenuItem, ContextMenuSeparator } from '@/components/ui/enhanced-context-menu'
import { toast } from '@/hooks/use-toast'
import { isMobileDevice } from '@/lib/check'
import { getFilePathOptions } from '@/lib/workspace'

interface CopyPathMenuProps {
  path: string
  disabled: boolean
}

async function getAbsolutePath(path: string) {
  const options = await getFilePathOptions(path)
  return options.baseDir ? join(await appDataDir(), options.path) : options.path
}

export function CopyPathMenu({ path, disabled }: CopyPathMenuProps) {
  const t = useTranslations('article.file.context')
  if (isMobileDevice()) return null

  async function handleCopyPath(kind: 'absolute' | 'relative') {
    try {
      await writeText(kind === 'absolute' ? await getAbsolutePath(path) : path)
      toast({ title: t('pathCopied') })
    } catch {
      toast({ title: t('copyPathFailed'), variant: 'destructive' })
    }
  }

  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuGroup>
        <ContextMenuItem inset disabled={disabled} onClick={() => handleCopyPath('absolute')} menuType="file">
          <Copy className="mr-2 size-4" />
          {t('copyPath')}
        </ContextMenuItem>
        <ContextMenuItem inset disabled={disabled} onClick={() => handleCopyPath('relative')} menuType="file">
          <Copy className="mr-2 size-4" />
          {t('copyRelativePath')}
        </ContextMenuItem>
      </ContextMenuGroup>
    </>
  )
}
