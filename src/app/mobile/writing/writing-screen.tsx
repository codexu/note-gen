'use client'

import { useTabReselect } from '../components/mobile-navigation'
import { resultIdentity, restoreMobileSearch, useMobileSearch, useSearchBackPreview } from '@/stores/mobile-search'

import { toast } from '@/hooks/use-toast'
import { useMobileSplitView } from '@/hooks/use-mobile'
import { MobileLoading } from '../components/mobile-feedback'
import { MobileEmptyPane } from '../components/mobile-empty-pane'
import { useInputsChanged } from '@/hooks/use-inputs-changed'
import type { MobileEditorHandle } from './mobile-editor'
import { MobileFileBrowser } from './custom-header'
import { EditorMenuProvider } from '@/contexts/editor-menu'
import { EditorHeader } from './editor-header'
import useArticleStore from '@/stores/article'
import { SwipeBack, type SwipeBackHandle } from '@/components/ui/swipe-back'
import { usePathname, useRouter } from 'next/navigation'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { editorPathsReferToSameFile, prepareActiveEditorDeactivation } from '@/lib/editor-deactivation'
import { useSyncActivity } from '@/stores/sync-activity'
import { useSelfHostedConflictStore } from '@/stores/self-hosted-conflicts'
import useChatStore from '@/stores/chat'
import useSettingStore from '@/stores/setting'
import useFileDeletionStore from '@/stores/file-deletion'
import { Spinner } from '@/components/ui/spinner'
import { useTranslations } from 'next-intl'

const MobileEditor = lazy(() => import('./mobile-editor'))

type WritingView = 'files' | 'editor'

export function WritingScreen({ isActive }: { isActive: boolean }) {
  const pathname = usePathname()
  const router = useRouter()
  const t = useTranslations('article.file.context')
  const common = useTranslations('common')
  const workspacePath = useSettingStore(state => state.workspacePath)
  const deletionProgress = useFileDeletionStore(state => (
    state.workspacePath === workspacePath ? state.progress : null
  ))
  const activeFilePath = useArticleStore(state => state.activeFilePath)
  const identity = resultIdentity('article', activeFilePath)
  const searchPreview = useSearchBackPreview(identity)
  const fromSearch = useMobileSearch(state => state.destination?.identity === identity)
  const requestedConflictId = useSelfHostedConflictStore(state => state.requestedId)
  const initCollapsibleList = useArticleStore(state => state.initCollapsibleList)
  const initSortSettings = useArticleStore(state => state.initSortSettings)
  const [view, setView] = useState<WritingView>('files')
  const tablet = useMobileSplitView()
  const [collapsed, setCollapsed] = useState(false)
  const split = tablet && (!collapsed || view === 'files')
  const browserVisible = split || view === 'files'
  const [initialized, setInitialized] = useState(false)
  const browserRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<MobileEditorHandle>(null)
  const swipeRef = useRef<SwipeBackHandle>(null)
  const switchingRef = useRef(false)
  useTabReselect('writing', isActive && view === 'editor' && !split, () => {
    if (tablet && collapsed && !fromSearch) setCollapsed(false)
    else swipeRef.current?.back()
  })
  const isWritingRoute = pathname === '/mobile/writing'

  useEffect(() => {
    let cancelled = false
    const activeElement = document.activeElement
    if (
      activeElement instanceof HTMLElement
      && activeElement.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    ) {
      activeElement.blur()
    }

    const initialize = async () => {
      await initCollapsibleList()
      await initSortSettings()
      if (cancelled) return
      setInitialized(true)
      const restoredPath = useArticleStore.getState().activeFilePath
      setView(restoredPath ? 'editor' : 'files')
      if (isWritingRoute) {
        useChatStore.getState().setMobileActiveContexts({ articlePath: restoredPath || null })
      }
    }

    void initialize().catch(error => {
      if (cancelled) return
      setInitialized(true)
      console.error('Failed to restore mobile file browser preferences:', error)
    })
    return () => {
      cancelled = true
    }
  }, [initCollapsibleList, initSortSettings])

  if (useInputsChanged([initialized, isWritingRoute, activeFilePath])) {
    if (isWritingRoute && initialized) setView(activeFilePath ? 'editor' : 'files')
    else if (!activeFilePath) setView('files')
  }
  useEffect(() => {
    if (isWritingRoute && initialized) {
      useChatStore.getState().setMobileActiveContexts({ articlePath: activeFilePath || null })
    }
  }, [activeFilePath, isWritingRoute, initialized])

  const fileRequested = useSyncActivity(state => isWritingRoute && !!activeFilePath
    && (state.requested === activeFilePath || state.requestedPull === activeFilePath))
  const hostedRequested = useSelfHostedConflictStore(state => {
    if (!requestedConflictId || !isWritingRoute || state.workspacePath !== workspacePath) return false
    const conflict = state.conflicts.find(item => item.id === requestedConflictId)
    return Boolean(conflict && editorPathsReferToSameFile(activeFilePath, conflict.relativePath, conflict.localRoot))
  })
  const conflictRequested = hostedRequested || fileRequested || (isWritingRoute && fromSearch)
  if (useInputsChanged([conflictRequested, requestedConflictId, activeFilePath], true) && conflictRequested) {
    setView('editor')
  }
  useEffect(() => {
    if (conflictRequested) useChatStore.getState().setMobileActiveContexts({ articlePath: activeFilePath })
  }, [activeFilePath, conflictRequested, requestedConflictId])

  const switchFile = useCallback(async (nextPath: string, returning = false) => {
    if (switchingRef.current) return

    const currentPath = useArticleStore.getState().activeFilePath
    if (nextPath === currentPath) {
      setView(nextPath ? 'editor' : 'files')
      return
    }

    const writingRoot = document.getElementById('mobile-writing')
    const activeElement = document.activeElement
    if (
      writingRoot
      && activeElement instanceof HTMLElement
      && writingRoot.contains(activeElement)
    ) {
      activeElement.blur()
    }
    if (currentPath && !prepareActiveEditorDeactivation()) return

    switchingRef.current = true
    try {
      if (currentPath) await editorRef.current?.flushPendingSave()
      if (useSettingStore.getState().workspacePath !== workspacePath
        || useArticleStore.getState().activeFilePath !== currentPath) return
      await useArticleStore.getState().setActiveFilePath(nextPath, true, {
        deactivationAlreadyPrepared: Boolean(currentPath),
      })
      if (useArticleStore.getState().activeFilePath !== nextPath) return
      if (nextPath) {
        setView('editor')
        return
      }
      setCollapsed(false)
      const chatState = useChatStore.getState()
      chatState.setLinkedResource(null)
      chatState.setLinkedResourcePreview(null)
      chatState.clearEditorSelectionQuote()
      chatState.setMobileActiveContexts({ articlePath: null })
      setView('files')
      if (returning) restoreMobileSearch(resultIdentity('article', currentPath), router)
    } catch (error) {
      toast({ title: common('error'), description: String(error), variant: 'destructive' })
    } finally {
      switchingRef.current = false
    }
  }, [common, workspacePath, router])

  return (
    <div id="mobile-writing" className='w-full h-full min-h-0 flex flex-col overflow-clip'>
      {deletionProgress?.hasRemote ? (
        <div role="status" aria-live="polite" className="flex shrink-0 items-center gap-2 border-b bg-background px-4 py-2 text-xs text-muted-foreground">
          <Spinner aria-hidden="true" className="size-3.5 shrink-0 motion-reduce:animate-none" />
          <span>{t('deleting')}</span>
          <span className="ml-auto tabular-nums">{deletionProgress.completed}/{deletionProgress.total}</span>
        </div>
      ) : null}
      <div className={split ? 'mobile-split-view min-h-0 flex-1' : 'relative min-h-0 flex-1'}>
        <div ref={browserRef} className="isolate h-full" inert={!browserVisible} aria-hidden={!browserVisible}>
          <MobileFileBrowser
            key={workspacePath}
            active={initialized && isActive && browserVisible}
            preview={initialized && isActive && !browserVisible && !fromSearch}
            detailVisible={view === 'editor'}
            onSelectFile={switchFile}
          />
        </div>
        <div className={split ? 'relative h-full' : 'absolute inset-0 z-10'} hidden={view !== 'editor'}>
          {activeFilePath && <SwipeBack
            ref={swipeRef}
            backIdentity={activeFilePath}
            enabled={isActive && view === 'editor'}
            inPlace={split || fromSearch}
            backdrop={split ? null : searchPreview}
            backdropRef={browserRef}
            className="bg-transparent"
            onBack={() => {
              // A successful close unmounts the editor. Reset only if a save
              // or navigation guard kept this same file open.
              void switchFile('', fromSearch).finally(() => {
                if (useArticleStore.getState().activeFilePath === activeFilePath) swipeRef.current?.reset()
              })
            }}
          >
            <div className="mobile-detail-surface flex h-full flex-col overflow-clip">
              <EditorMenuProvider>
                <EditorHeader
                  key={activeFilePath}
                  snapshot={() => editorRef.current?.snapshot()}
                  onBack={() => swipeRef.current?.back()}
                  sidebarVisible={split}
                  onToggleSidebar={tablet ? () => setCollapsed(value => !value) : undefined}
                />
                <div className="mobile-document-body min-h-0 flex-1 overflow-clip">
                  <Suspense fallback={<MobileLoading layout="document" />}>
                    <MobileEditor ref={editorRef} isActive={isActive && view === 'editor'} />
                  </Suspense>
                </div>
              </EditorMenuProvider>
            </div>
          </SwipeBack>}
        </div>
        {split && view === 'files' && <MobileEmptyPane kind="note" />}
      </div>
    </div>
  )
}
