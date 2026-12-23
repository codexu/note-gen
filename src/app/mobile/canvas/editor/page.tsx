'use client'

import { resultIdentity, restoreMobileSearch, useMobileSearch, useSearchBackPreview } from '@/stores/mobile-search'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import dynamic from 'next/dynamic'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Redo2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useTabReselect } from '../../components/mobile-navigation'
import { visibleMobileDismiss } from '@/hooks/use-mobile-back'
import { MobileLoading, MobileState } from '../../components/mobile-feedback'

import { MobileCanvasPage } from '@/app/mobile/canvas/page'
import { Button } from '@/components/ui/button'
import { SwipeBack, type SwipeBackHandle } from '@/components/ui/swipe-back'
import { MobileBackButton } from '@/components/mobile-back-button'
import emitter from '@/lib/emitter'
import useCanvasStore from '@/stores/canvas'
import useChatStore from '@/stores/chat'

const CanvasEditor = dynamic(
  () => import('@/app/core/main/canvas/canvas-editor').then(module => module.CanvasEditor),
  { ssr: false, loading: () => <MobileLoading layout="document" /> }
)

interface MobileCanvasEditorScreenProps {
  canvasId: string
}

export function MobileCanvasEditorScreen({ canvasId }: MobileCanvasEditorScreenProps) {
  const router = useRouter()
  const pathname = usePathname()
  const isActive = pathname === '/mobile/canvas/editor'
  const t = useTranslations('canvas')
  const project = useCanvasStore(state => state.projects.find(item => item.id === canvasId))
  const ready = useCanvasStore(state => Boolean(state.documents[canvasId]))
  const [failure, setFailure] = useState<'missingProject' | 'loadFailed'>()
  const [attempt, setAttempt] = useState(0)
  const openProject = useCanvasStore(state => state.openProject)
  const setActiveCanvasId = useCanvasStore(state => state.setActiveCanvasId)
  const setSelectionContext = useCanvasStore(state => state.setSelectionContext)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const swipeBackRef = useRef<SwipeBackHandle>(null)

  const searchIdentity = resultIdentity('canvas', canvasId)
  const searchPreview = useSearchBackPreview(searchIdentity)
  const fromSearch = useMobileSearch(state => state.destination?.identity === searchIdentity)
  const search = useTranslations('search.mobile')
  const returnToList = useCallback(() => {
    setActiveCanvasId(null)
    setSelectionContext(null)
    useChatStore.getState().setMobileActiveContexts({ canvasId: null })
    if (!restoreMobileSearch(searchIdentity, router)) router.replace('/mobile/canvas', { scroll: false })
  }, [router, searchIdentity, setActiveCanvasId, setSelectionContext])

  useEffect(() => {
    if (!canvasId || !isActive) return
    let current = true
    useChatStore.getState().setMobileActiveContexts({ canvasId })
    void openProject(canvasId).then(project => {
      if (current) setFailure(project ? undefined : 'missingProject')
    }).catch(error => {
      if (!current) return
      console.error('Could not open canvas', error)
      setFailure('loadFailed')
    })
    return () => { current = false }
  }, [attempt, canvasId, isActive, openProject])

  useTabReselect('canvas', isActive, () => swipeBackRef.current?.back())
  const canLeaveCanvas = useCallback(() => {
    const editor = document.getElementById('mobile-canvas-editor')
    const dismiss = editor && visibleMobileDismiss(editor)
    if (!dismiss) return true
    dismiss.click()
    return false
  }, [])

  const queryCanUndoRedo = useCallback(() => {
    if (!canvasId) return
    emitter.emit('canvas-can-undo-redo', {
      canvasId,
      resolve: can => {
        setCanUndo(can.undo)
        setCanRedo(can.redo)
      },
    })
  }, [canvasId])

  if (useInputsChanged([canvasId, queryCanUndoRedo])) {
    setCanUndo(false)
    setCanRedo(false)
    setFailure(undefined)
  }

  useEffect(() => {

    const handleUndoRedoChanged = ({
      canvasId: changedCanvasId,
      undo,
      redo,
    }: {
      canvasId: string
      undo: boolean
      redo: boolean
    }) => {
      if (changedCanvasId !== canvasId) return
      setCanUndo(undo)
      setCanRedo(redo)
    }

    emitter.on('canvas-undo-redo-changed', handleUndoRedoChanged)
    const frame = window.requestAnimationFrame(queryCanUndoRedo)

    return () => {
      window.cancelAnimationFrame(frame)
      emitter.off('canvas-undo-redo-changed', handleUndoRedoChanged)
    }
  }, [canvasId, queryCanUndoRedo])

  if (!canvasId) {
    return <MobileState kind="error" title={t('missingProject')} action={t('manager.title')} onAction={returnToList} />
  }

  return (
    <SwipeBack
      ref={swipeBackRef}
      backIdentity={canvasId}
      enabled={isActive}
      beforeBack={canLeaveCanvas}
      onBack={returnToList}
      inPlace={fromSearch}
      backdrop={fromSearch ? searchPreview : <MobileCanvasPage preview />}
    >
      <div id="mobile-canvas-editor" className="mobile-detail-surface flex h-full min-h-0 w-full flex-col bg-background">
        <header className="mobile-page-header flex shrink-0 items-center gap-2 border-b px-2">
          <MobileBackButton
            label={fromSearch ? search('back') : t('manager.title')}
            onClick={() => swipeBackRef.current?.back()}
          />
          <h1 className="mobile-page-title min-w-0 flex-1 truncate">
            {project?.title || t(failure ? 'manager.title' : 'loading')}
          </h1>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('undo')}
            disabled={!canUndo}
            onClick={() => emitter.emit('canvas-undo', { canvasId })}
          >
            <Undo2 />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('redo')}
            disabled={!canRedo}
            onClick={() => emitter.emit('canvas-redo', { canvasId })}
          >
            <Redo2 />
          </Button>
        </header>
        <div className="relative min-h-0 flex-1">
          {/* React Flow owns the rest of the drawing surface, including pinch zoom. */}
          {ready && isActive && <div aria-hidden className="mobile-canvas-back-edge absolute inset-y-0 left-0 z-20 w-4 touch-pan-y" />}
          {ready ? <CanvasEditor key={canvasId} canvasId={canvasId} mobile isActive={isActive} />
            : failure === 'missingProject' ? <MobileState kind="error" title={t(failure)}
              action={t('manager.title')} onAction={returnToList} />
            : failure ? <MobileState kind="error" title={t(failure)} onAction={() => {
              setFailure(undefined)
              setAttempt(value => value + 1)
            }} />
            : <MobileLoading layout="document" />}

        </div>
      </div>
    </SwipeBack>
  )
}

export default function MobileCanvasEditorPage() {
  const searchParams = useSearchParams()
  return <MobileCanvasEditorScreen canvasId={searchParams.get('id') || ''} />
}
