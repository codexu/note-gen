'use client'

import { Editor } from '@tiptap/react'
import { Copy, FileCode, FileJson, FileText } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from '@/hooks/use-toast'
import { writeClipboardBlocks } from '../markdown-selection'
import { markdownToPlainText } from '@/lib/markdown-to-plain-text'
import { parseMarkdownToJson, renderMarkdownToHtml, type MarkdownExportSource } from '../markdown-export'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

interface CopyButtonProps {
  editor: Editor
  sourceMode?: boolean
  markdown?: string
  getMarkdown?: () => string
  kind?: MarkdownExportSource['kind']
  submenuLabel?: string
}

type CopyFormat = 'markdown' | 'html' | 'json' | 'text'

export function CopyButton({ editor, sourceMode, markdown, getMarkdown, kind, submenuLabel }: CopyButtonProps) {
  const t = useTranslations('record.mark.detail')
  const controls = useTranslations('editor.controls')
  const label = kind === 'record' ? t('copyBody') : controls('copyDocument')
  const [isOpen, setIsOpen] = useState(false)
  const [copying, setCopying] = useState<CopyFormat | null>(null)

  const copyToClipboard = useCallback(async (
    getContent: () => string | Promise<string | void>,
    format: CopyFormat
  ) => {
    try {
      setCopying(format)
      const content = await getContent()
      if (typeof content === 'string') await navigator.clipboard.writeText(content)
      toast({
        title: controls('copyDone'),
        description: controls('copiedFormat', { format: format.toUpperCase() })
      })
    } catch {
      toast({
        title: controls('copyError'),
        description: controls('copyErrorDetail'),
        variant: 'destructive'
      })
    } finally {
      setCopying(null)
      setIsOpen(false)
    }
  }, [controls])

  const getCurrentMarkdown = useCallback(
    () => getMarkdown?.() ?? markdown ?? editor.getMarkdown(),
    [editor, getMarkdown, markdown],
  )

  const handleCopyMarkdown = useCallback(() => {
    void copyToClipboard(() => {
      if (sourceMode || markdown !== undefined || !editor.markdown || editor.isDestroyed) {
        return getCurrentMarkdown()
      }
      const { doc } = editor.state
      return writeClipboardBlocks(editor.view, editor.markdown, doc.slice(0, doc.content.size))
    }, 'markdown')
  }, [copyToClipboard, editor, getCurrentMarkdown, markdown, sourceMode])

  const handleCopyHtml = useCallback(() => {
    void copyToClipboard(
      () => kind === 'record' || getMarkdown || markdown !== undefined
        ? renderMarkdownToHtml(getCurrentMarkdown(), undefined, kind)
        : editor.getHTML(),
      'html'
    )
  }, [copyToClipboard, editor, getCurrentMarkdown, getMarkdown, kind, markdown])

  const handleCopyJson = useCallback(() => {
    void copyToClipboard(
      () => JSON.stringify(
        getMarkdown || markdown !== undefined ? parseMarkdownToJson(getCurrentMarkdown()) : editor.getJSON(),
        null,
        2
      ),
      'json'
    )
  }, [copyToClipboard, editor, getCurrentMarkdown, getMarkdown, markdown])

  const handleCopyText = useCallback(() => {
    void copyToClipboard(
      () => getMarkdown || markdown !== undefined
        ? markdownToPlainText(getCurrentMarkdown())
        : editor.getText(),
      'text'
    )
  }, [copyToClipboard, editor, getCurrentMarkdown, getMarkdown, markdown])

  const formats = (
    <DropdownMenuGroup>
      <DropdownMenuItem onClick={handleCopyMarkdown} disabled={copying !== null}>
        <FileText size={12} />
        <span>Markdown</span>
      </DropdownMenuItem>
      <DropdownMenuItem onClick={handleCopyHtml} disabled={copying !== null}>
        <FileCode size={12} />
        <span>HTML</span>
      </DropdownMenuItem>
      <DropdownMenuItem onClick={handleCopyJson} disabled={copying !== null}>
        <FileJson size={12} />
        <span>JSON</span>
      </DropdownMenuItem>
      <DropdownMenuItem onClick={handleCopyText} disabled={copying !== null}>
        <FileText size={12} />
        <span>{controls('plainText')}</span>
      </DropdownMenuItem>
    </DropdownMenuGroup>
  )

  if (submenuLabel !== undefined) {
    return (
      <DropdownMenuSub open={isOpen} onOpenChange={setIsOpen}>
        <DropdownMenuSubTrigger>
          <Copy />
          {submenuLabel}
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent>{formats}</DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    )
  }

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <button
          title={label}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Copy className="size-3" />
          <span className="whitespace-nowrap max-xl:in-[.mobile-editor-footer]:sr-only">{label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={4}
      >
        {formats}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export default CopyButton
