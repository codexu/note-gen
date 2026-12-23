'use client'

import { EditorMenuContents } from '@/contexts/editor-menu'
import { useSyncActivity } from '@/stores/sync-activity'
import { MobileActionDrawer } from '@/app/mobile/components/mobile-action-drawer'
import { shareDocument } from '@/stores/mobile-transfer'
import { toast } from '@/hooks/use-toast'
import { Ellipsis, Share, List, PanelLeftClose, PanelLeftOpen, RotateCw, Search, X } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { useMobileSearch, resultIdentity } from '@/stores/mobile-search'
import { Button } from '@/components/ui/button'
import { MobileBackButton } from '@/components/mobile-back-button'
import emitter from '@/lib/emitter'
import useArticleStore from '@/stores/article'

interface EditorHeaderProps {
  snapshot: () => string | undefined
  onBack: () => void | Promise<void>
  sidebarVisible: boolean
  onToggleSidebar?: () => void
}

export function EditorHeader({ snapshot, onBack, sidebarVisible, onToggleSidebar }: EditorHeaderProps) {
  const tTransfer = useTranslations('mobileTransfer')
  const tNavigation = useTranslations('navigation')
  const tCommon = useTranslations('common')
  const tEditor = useTranslations('article.editor')
  const tMobile = useTranslations('article.file.mobile')
  const tOutline = useTranslations('editor.outline')
  const tDiskReload = useTranslations('editor.diskReload')
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const tActivity = useTranslations('syncOverview.activity')
  const warning = useSyncActivity(state => {
    if (state.saves.get(activeFilePath) === 'failed') return 'saveFailed'
    const phase = state.files.get(activeFilePath)?.phase
    return phase === 'failed' || phase === 'conflict' ? phase : null
  })
  const loading = useArticleStore(state => state.loading)
  const fromSearch = useMobileSearch(state => state.destination?.identity === resultIdentity('article', activeFilePath))
  const tSearch = useTranslations('search.mobile')
  const fileName = activeFilePath.split('/').pop() || tMobile('editor')

  return (
    <header className="mobile-page-header flex w-full shrink-0 items-center gap-2 border-b bg-background px-2 text-sm">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {fromSearch ? <MobileBackButton label={tSearch('back')} onClick={onBack} /> : onToggleSidebar ? (
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleSidebar}
            aria-expanded={sidebarVisible}
            aria-label={tNavigation(sidebarVisible ? 'hideLeftSidebar' : 'showLeftSidebar')}
          >
            {sidebarVisible ? <PanelLeftClose /> : <PanelLeftOpen />}
          </Button>
        ) : <MobileBackButton onClick={onBack} label={tMobile('backToFiles')} />}
        <div className="mobile-page-title min-w-0 flex-1 truncate" title={fileName}>
          {fileName}
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        <Button
          variant="ghost"
          size="icon"
          disabled={!activeFilePath || loading}
          onClick={() => {
            const markdown = snapshot()
            if (markdown === undefined) {
              toast({ title: tTransfer('notReady'), mobile: true })
              return
            }
            shareDocument({ baseName: fileName, markdown, sourcePath: activeFilePath })
          }}
          aria-label={tTransfer('shareTitle')}
        >
          <Share />
        </Button>
        <MobileActionDrawer title={fileName}
          trigger={
            <Button variant="ghost" size="icon" className="relative"
              aria-label={[tTransfer('more'), warning && tActivity(warning)].filter(Boolean).join(' · ')}>
              <Ellipsis />
              {warning && <span role="alert" className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive">
                <span className="sr-only">{tActivity(warning)}</span>
              </span>}
            </Button>
          }
          renderExtraItems={dismiss => <EditorMenuContents dismiss={dismiss} />}
          items={[
            { key: 'search', label: tEditor('search.placeholder'), icon: <Search />,
              afterClose: () => { emitter.emit('editor-search-trigger') } },
            { key: 'outline', label: tOutline('open'), icon: <List />,
              afterClose: () => { emitter.emit('mobile-editor-toggle-outline') } },
            { key: 'reload', label: tDiskReload('action'), icon: <RotateCw />, disabled: !activeFilePath || loading,
              afterClose: () => { emitter.emit('editor-reload-from-disk', { path: activeFilePath }) } },
          ]}
        />
        {onToggleSidebar && !fromSearch && (
          <Button variant="ghost" size="icon" onClick={onBack} aria-label={tCommon('close')}>
            <X />
          </Button>
        )}
      </div>
    </header>
  )
}
