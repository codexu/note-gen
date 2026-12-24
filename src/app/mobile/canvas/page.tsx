'use client'

import { scrollListToTop, useTabReselect } from '../components/mobile-navigation'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CanvasThumbnail } from '@/app/core/main/canvas/canvas-thumbnail'
import { useRouter } from 'next/navigation'
import {
  ArrowDownAZ,
  BrainCircuit,
  History,
  CalendarDays,
  Columns3,
  CopyPlus,
  EllipsisVertical,
  FilePlus2,
  Grid2X2,
  Palette,
  Pencil,
  Pin,
  PinOff,
  ShieldQuestion,
  Timer,
  Trash2,
  Workflow,
} from 'lucide-react'
import { useTranslations } from 'next-intl'

import { toast } from '@/hooks/use-toast'
import { mobileHaptic } from '@/lib/mobile-haptics'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { MobileMeSheet } from '@/app/mobile/components/mobile-me-sheet'
import { MobileSearchField } from '@/app/mobile/components/mobile-search-field'
import { MobileListGestures } from '../components/mobile-list-gestures'
import { MobileActionDrawer } from '@/app/mobile/components/mobile-action-drawer'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/responsive-dialog'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { MobileLoading, MobileNotice, MobileState } from '../components/mobile-feedback'
import { isAutoDataSyncProviderConfigured, refreshRemoteDrawingsNow } from '@/lib/sync/auto-data-sync-queue'
import useCanvasStore from '@/stores/canvas'
import useChatStore from '@/stores/chat'
import useSettingStore from '@/stores/setting'
import type { CanvasProjectSummary, CanvasProjectType } from '@/types/canvas'

const TEMPLATE_ICONS = {
  blank: FilePlus2,
  flowchart: Workflow,
  mindmap: BrainCircuit,
  timeline: Timer,
  quadrant: Grid2X2,
  kanban: Columns3,
  swot: ShieldQuestion,
} satisfies Record<CanvasProjectType, typeof FilePlus2>

let mobileCanvasScrollTop = 0
let mobileCanvasSearch = ''

interface MobileCanvasPageProps {
  preview?: boolean
}

export function MobileCanvasPage({ preview = false }: MobileCanvasPageProps = {}) {
  const router = useRouter()
  const t = useTranslations('canvas')
  const common = useTranslations('common')
  const feedback = useTranslations('mobileFeedback')
  const search = useTranslations('search')
  const navigation = useTranslations('navigation')
  const more = useTranslations('settings.collection')
  const projects = useCanvasStore(state => state.projects)
  const loading = useCanvasStore(state => state.loading)
  const loadProjects = useCanvasStore(state => state.loadProjects)
  const createProject = useCanvasStore(state => state.createProject)
  const [listState, setListState] = useState<'loading' | 'ready' | 'failed'>(preview ? 'ready' : 'loading')
  const [attempt, setAttempt] = useState(0)
  const [creating, setCreating] = useState<CanvasProjectType | null>(null)
  const [createFailed, setCreateFailed] = useState(false)
  const creatingRef = useRef(false)
  const setActiveCanvasId = useCanvasStore(state => state.setActiveCanvasId)
  const duplicateProject = useCanvasStore(state => state.duplicateProject)
  const deleteProject = useCanvasStore(state => state.deleteProject)
  const renameProject = useCanvasStore(state => state.renameProject)
  const togglePin = useCanvasStore(state => state.togglePin)
  const sortMode = useSettingStore(state => state.canvasManagerSortMode)
  const setSortMode = useSettingStore(state => state.setCanvasManagerSortMode)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [prompt, setPrompt] = useState<{ kind: 'rename' | 'delete', project: CanvasProjectSummary } | null>(null)
  const [saving, setSaving] = useState(false)
  const submitting = useRef(false)
  const returnRow = useRef<HTMLElement | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const [query, setQuery] = useState(() => mobileCanvasSearch)
  const keyword = query.trim().toLowerCase()

  useEffect(() => {
    if (preview) return
    setActiveCanvasId(null)
    useChatStore.getState().setMobileActiveContexts({ canvasId: null })
    let cancelled = false
    void loadProjects().then(() => {
      if (!cancelled) setListState('ready')
    }).catch(error => {
      if (cancelled) return
      console.error('Could not load canvases', error)
      setListState('failed')
    })
    return () => { cancelled = true }
  }, [attempt, loadProjects, preview, setActiveCanvasId])

  async function refreshDrawings() {
    try {
      if (!await refreshRemoteDrawingsNow()) {
        throw new Error('Remote drawing refresh did not complete')
      }
    } finally {
      await loadProjects()
    }
  }

  function retryList() {
    setListState('loading')
    setAttempt(value => value + 1)
  }

  function updateQuery(value: string) {
    mobileCanvasSearch = value
    mobileCanvasScrollTop = 0
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0
    setQuery(value)
  }

  useTabReselect('canvas', !preview, () => {
    if (query) updateQuery('')
    else scrollListToTop(scrollContainerRef.current)
  })

  const restored = useRef(false)
  useLayoutEffect(() => {
    if (restored.current || !projects.length || !scrollContainerRef.current) return
    restored.current = true
    scrollContainerRef.current.scrollTop = mobileCanvasScrollTop
  }, [projects.length])

  const sortedProjects = useMemo(() => {
    return [...projects].sort((left, right) => {
      if (Boolean(left.pinnedAt) !== Boolean(right.pinnedAt)) return left.pinnedAt ? -1 : 1
      if (left.pinnedAt && right.pinnedAt) return right.pinnedAt - left.pinnedAt
      if (sortMode === 'created') return right.createdAt - left.createdAt
      if (sortMode === 'name') return left.title.localeCompare(right.title)
      return right.updatedAt - left.updatedAt
    })
  }, [projects, sortMode])

  const visibleProjects = useMemo(() => keyword
    ? sortedProjects.filter(project => project.title.toLowerCase().includes(keyword))
    : sortedProjects, [keyword, sortedProjects])

  async function handleCreate(canvasType: CanvasProjectType) {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(canvasType)
    setCreateFailed(false)
    try {
      const project = await createProject(canvasType, t(`templates.${canvasType}`))
      if (!project) throw new Error('Canvas unavailable after creation')
      setTemplateOpen(false)
      if (query) updateQuery('')
      handleOpen(project.id)
    } catch (error) {
      console.error('Could not create canvas', error)
      setCreateFailed(true)
    } finally {
      creatingRef.current = false
      setCreating(null)
    }
  }

  function handleOpen(projectId: string) {
    router.replace(`/mobile/canvas/editor?id=${encodeURIComponent(projectId)}`)
  }

  function showPrompt(kind: 'rename' | 'delete', project: CanvasProjectSummary) {
    // Keep the title intact during the exit animation, including after deletion.
    setEditingTitle(project.title)
    setPrompt({ kind, project })
  }

  function dismissPrompt(open: boolean) {
    if (!open && !submitting.current) setPrompt(null)
  }

  function restoreFocus(event: Event) {
    // Lazy menus replace the trigger button on first open. The row is stable.
    const trigger = returnRow.current?.querySelector<HTMLElement>('[data-row-actions]')
    if (!trigger?.isConnected) return
    event.preventDefault()
    trigger.focus({ preventScroll: true })
  }

  async function submitPrompt() {
    if (!prompt || submitting.current || (prompt.kind === 'rename' && !editingTitle.trim())) return
    submitting.current = true
    setSaving(true)
    try {
      if (prompt.kind === 'delete') {
        await deleteProject(prompt.project.id, await isAutoDataSyncProviderConfigured())
      } else if (editingTitle.trim() !== prompt.project.title) {
        await renameProject(prompt.project.id, editingTitle.trim())
      }
      setPrompt(null)
      mobileHaptic('success')
    } catch (error) {
      console.error('Canvas action failed:', error)
      mobileHaptic('error')
      toast({ title: common('error'), variant: 'destructive' })
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <header className="mobile-page-header flex w-full shrink-0 items-center gap-2 border-b bg-background px-2">
        <MobileMeSheet active={!preview} />
        <h1 className="mobile-page-title min-w-0 flex-1 truncate">{navigation('canvases')}</h1>
        <div className="ml-auto flex shrink-0 items-center">
          <Drawer open={templateOpen} dismissible={!creating} onOpenChange={open => {
            if (creatingRef.current) return
            setCreateFailed(false)
            setTemplateOpen(open)
          }}>
            <DrawerTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={t('new')}>
                <FilePlus2 />
              </Button>
            </DrawerTrigger>
            <DrawerContent>
              <DrawerHeader>
                <DrawerTitle>{t('chooseTemplate')}</DrawerTitle>
                <DrawerDescription>{t('empty.description')}</DrawerDescription>
              </DrawerHeader>
              {createFailed && <p role="status" className="px-4 pb-3 text-center text-danger-text">{feedback('createCanvas')}</p>}
              <div className="grid grid-cols-2 gap-2 px-4 pb-[calc(1rem+var(--mobile-safe-bottom))]">
                {(Object.keys(TEMPLATE_ICONS) as CanvasProjectType[]).map(canvasType => {
                  const Icon = TEMPLATE_ICONS[canvasType]
                  return (
                    <Button
                      key={canvasType}
                      disabled={!!creating}
                      aria-busy={creating === canvasType}
                      type="button"
                      variant="outline"
                      className="h-auto min-h-14 min-w-0 justify-start whitespace-normal wrap-anywhere py-2 text-start"
                      onClick={() => void handleCreate(canvasType)}
                    >
                      {creating === canvasType ? <Spinner /> : <Icon data-icon="inline-start" />}
                      {t(`templates.${canvasType}`)}
                    </Button>
                  )
                })}
              </div>
            </DrawerContent>
          </Drawer>
          <MobileActionDrawer
            title={t('more')}
            trigger={
              <Button variant="ghost" size="icon" aria-label={t('more')}>
                <EllipsisVertical />
              </Button>
            }
            items={[
              {
                key: 'updated',
                label: t('manager.sort.updated'),
                icon: <History />,
                selected: sortMode === 'updated',
                onSelect: () => setSortMode('updated'),
              },
              {
                key: 'created',
                label: t('manager.sort.created'),
                icon: <CalendarDays />,
                selected: sortMode === 'created',
                onSelect: () => setSortMode('created'),
              },
              {
                key: 'name',
                label: t('manager.sort.name'),
                icon: <ArrowDownAZ />,
                selected: sortMode === 'name',
                onSelect: () => setSortMode('name'),
              },
            ]}
          />
        </div>
      </header>

      <div className="shrink-0 px-3 py-2">
        <MobileSearchField value={query} onChange={updateQuery} placeholder={t('manager.searchPlaceholder')} />
      </div>

      <div
        ref={scrollContainerRef}
        data-mobile-scroll-root={preview ? undefined : ''}
        className="mobile-under-dock-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3"
        onScroll={(event) => {
          if (!preview) mobileCanvasScrollTop = event.currentTarget.scrollTop
        }}
      >
        <MobileListGestures kind="canvas" list={scrollContainerRef} identity={sortMode + '/' + keyword}
          enabled={!preview && listState === 'ready'} busy={loading} refresh={refreshDrawings} />
        {listState === 'failed' && !!visibleProjects.length && (
          <MobileNotice title={feedback('canvas')} onRetry={retryList} />
        )}
        {!visibleProjects.length && listState === 'failed' ? (
          <MobileState kind="error" title={feedback('canvas')} onAction={retryList} />
        ) : listState === 'loading' && !visibleProjects.length ? (
          <MobileLoading layout="canvas" />
        ) : keyword && !visibleProjects.length ? (
          <MobileState kind="search" title={t('manager.noResults')} action={search('clear')} onAction={() => updateQuery('')} />
        ) : visibleProjects.length === 0 ? (
          <Empty className="min-h-[60vh] border-0">
            <EmptyHeader>
              <EmptyMedia variant="icon"><Palette /></EmptyMedia>
              <EmptyTitle>{t('empty.title')}</EmptyTitle>
              <EmptyDescription>{t('empty.description')}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => { setCreateFailed(false); setTemplateOpen(true) }}>
                <FilePlus2 data-icon="inline-start" />
                {t('new')}
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="grid grid-cols-2 gap-3 min-[700px]:grid-cols-3 min-[980px]:grid-cols-4">
            {visibleProjects.map(project => (
              <div key={project.id} className="relative rounded-xl" data-gesture-row={preview ? undefined : project.id}>
                <div data-gesture-surface="" className="relative">
                  <button
                    type="button"
                    className="w-full min-w-0 overflow-hidden rounded-xl border bg-card text-left transition-colors active:bg-accent"
                    onClick={() => handleOpen(project.id)}
                  >
                    <CanvasThumbnail project={project} mobile />
                    <span className="mobile-list-title block truncate px-3 py-2.5 font-medium">{project.title}</span>
                    {project.pinnedAt ? (
                      <span className="pointer-events-none absolute left-1.5 top-1.5 rounded-md bg-background/85 p-1 text-primary">
                        <Pin className="size-3" />
                      </span>
                    ) : null}
                  </button>
                  <div className="absolute right-1.5 top-1.5">
                    <MobileActionDrawer deferMount
                      title={project.title}
                      trigger={
                        <Button
                          type="button"
                          variant="secondary"
                          size="icon-sm"
                          data-row-actions
                          aria-label={more('more', { name: project.title })}
                          onClick={event => {
                            event.stopPropagation()
                            returnRow.current = event.currentTarget.closest<HTMLElement>('[data-gesture-row]')
                          }}
                        >
                          <EllipsisVertical />
                        </Button>
                      }
                      items={() => [
                        {
                          key: 'pin',
                          label: project.pinnedAt ? t('manager.unpin') : t('manager.pin'),
                          icon: project.pinnedAt ? <PinOff /> : <Pin />,
                          onSelect: () => togglePin(project.id),
                        },
                        {
                          key: 'rename',
                          label: t('rename'),
                          icon: <Pencil />,
                          afterClose: () => showPrompt('rename', project),
                        },
                        {
                          key: 'duplicate',
                          label: t('duplicate'),
                          icon: <CopyPlus />,
                          onSelect: async () => {
                            const copy = await duplicateProject(project.id, t('duplicateTitle', { title: project.title }))
                            if (!copy) throw new Error('Canvas copy unavailable')
                          },
                        },
                        {
                          key: 'delete',
                          label: t('delete'),
                          icon: <Trash2 />,
                          afterClose: () => showPrompt('delete', project),
                          destructive: true,
                          separatorBefore: true,
                        },
                      ]}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ResponsiveDialog open={prompt?.kind === 'rename'} onOpenChange={dismissPrompt}>
        <ResponsiveDialogContent onCloseAutoFocus={restoreFocus} onOpenAutoFocus={event => {
          event.preventDefault()
          const input = event.currentTarget instanceof HTMLElement && event.currentTarget.querySelector('input')
          if (input) {
            input.focus({ preventScroll: true })
            input.select()
          }
        }}>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{t('rename')}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{t('manager.title')}</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <div className="px-4">
            <Input
              aria-label={t('rename')}
              enterKeyHint="done"
              readOnly={saving}
              value={editingTitle}
              onChange={event => setEditingTitle(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
                event.preventDefault()
                void submitPrompt()
              }}
            />
          </div>
          <ResponsiveDialogFooter className="flex-row">
            <Button className="flex-1" variant="outline" disabled={saving} onClick={() => dismissPrompt(false)}>
              {common('cancel')}
            </Button>
            <Button className="flex-1" disabled={!editingTitle.trim() || saving} aria-busy={saving} onClick={() => void submitPrompt()}>
              {saving && <Spinner />}
              {t('rename')}
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
      <AlertDialog open={prompt?.kind === 'delete'} onOpenChange={dismissPrompt}>
        <AlertDialogContent onCloseAutoFocus={restoreFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteDialog.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteDialog.description', { title: editingTitle })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>{t('deleteDialog.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={saving} aria-busy={saving} onClick={event => {
              event.preventDefault()
              void submitPrompt()
            }}>
              {saving && <Spinner />}
              {t('deleteDialog.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

export default MobileCanvasPage
