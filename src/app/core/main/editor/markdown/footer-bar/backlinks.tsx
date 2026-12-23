'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Link2, Loader2 } from 'lucide-react'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { getAllMarkdownFiles } from '@/lib/files'
import { getFilePathOptions, toWorkspaceRelativePath } from '@/lib/workspace'
import { createCjkMarkdownLexer } from '@/lib/markdown/cjk-emphasis'
import { isMobileDevice } from '@/lib/check'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { getLinkProtocol, normalizePathForCompare, resolveLocalLinkPath } from '../editor-file-links'

export function Backlinks({ path, showLabel }: { path: string, showLabel?: boolean }) {
  const t = useTranslations('editor.backlinks')
  const isMobile = isMobileDevice()
  const workspace = useSettingStore(state => state.workspacePath)
  const [open, setOpen] = useState(false)
  const [matches, setMatches] = useState<string[]>([])
  const [incomplete, setIncomplete] = useState(false)
  const [loading, setLoading] = useState(false)

  if (useInputsChanged([open, path, workspace], true) && open) {
    setMatches([])
    setLoading(true)
    setIncomplete(false)
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    async function collect() {
      const target = normalizePathForCompare(await toWorkspaceRelativePath(path))
      const files = await getAllMarkdownFiles(false, true)
      const parser = createCjkMarkdownLexer()
      const links: string[] = []
      let skipped = false
      // Limit concurrent file reads. Only inspect local files on explicit
      // request, and never fetch remote placeholders or follow symlinks.
      for (let i = 0; i < files.length && !cancelled; i += 4) {
        await Promise.all(files.slice(i, i + 4).map(async file => {
          const relative = file.relativePath
          if (normalizePathForCompare(relative) === target) return
          try {
            const options = await getFilePathOptions(relative)
            if (cancelled) return
            const text = await readTextFile(options.path, { baseDir: options.baseDir })
            if (cancelled || !text.includes('[')) return
            let found = false
            parser.walkTokens(parser.lexer(text), token => {
              if (found || token.type !== 'link' || !token.href || getLinkProtocol(token.href)) return
              const destination = resolveLocalLinkPath(token.href, relative)
              found = normalizePathForCompare(destination) === target
            })
            if (found) links.push(relative)
          } catch { skipped = true }
        }))
      }
      if (!cancelled) {
        setMatches(links.sort((a, b) => a.localeCompare(b)))
        setIncomplete(skipped)
      }
    }
    void collect().catch(() => { if (!cancelled) setIncomplete(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [open, path, workspace])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={isMobile && !showLabel ? 'icon-xs' : 'xs'}
          className={isMobile ? undefined : 'px-1.5'}
          title={t('tooltip')}
          aria-label={t('title')}
        >
          <Link2 />
          {(!isMobile || showLabel) && <span>{t('title')}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 max-w-[90vw] gap-2 p-3">
        <h3 className="text-sm font-medium">{t('panelTitle')}</h3>
        {loading ? <Loader2 className="size-4 animate-spin" aria-label={t('loading')} /> : (
          <div className="max-h-60 overflow-y-auto text-xs">
            {!matches.length && !incomplete && <p className="text-muted-foreground">{t('empty')}</p>}
            {matches.map(relative => (
              <button type="button" key={relative} className="block w-full truncate rounded px-2 py-1.5 text-left hover:bg-muted"
                title={relative} onClick={() => {
                  setOpen(false)
                  void useArticleStore.getState().setActiveFilePath(relative, true, isMobile ? undefined : { tabOpenMode: 'preview' })
                }}>{relative}</button>
            ))}
            {incomplete && <p className="text-muted-foreground">{t('partial')}</p>}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
