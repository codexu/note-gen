'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { Store } from '@tauri-apps/plugin-store'
import { MoreHorizontal, Pin, PinOff } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { useDocumentMenu } from '@/hooks/use-document-menu'
import { useDesktopTitleBar } from '@/hooks/use-desktop-title-bar'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { Editor } from '@tiptap/core'
import dynamic from 'next/dynamic'
import { LazyTipTapEditor } from '@/app/core/main/editor/markdown/lazy-tiptap-editor'
import useArticleStore from '@/stores/article'
import {
  loadEditorWindowSession,
  removeEditorWindowSession,
  type EditorWindowSession,
} from '@/lib/editor-windows'
import { prepareActiveEditorDeactivation } from '@/lib/editor-deactivation'
import emitter from '@/lib/emitter'
import { saveEditorText, type EditorTextSaveState } from '@/lib/editor-text-save'
import { WindowTitleBar } from '@/components/window-title-bar'
import { setRuntimeWorkspaceRoot } from '@/lib/workspace'
import { PluginCommandPalette } from '@/components/plugins/plugin-command-palette'
import { PluginHostBridge } from '@/components/plugins/plugin-host-bridge'
import useSettingStore, { defaultEditorTools, DEVELOPER_MODE_CHANGED_EVENT } from '@/stores/setting'

const Outline = dynamic(() => import('@/app/core/main/editor/markdown/outline'), { ssr: false })

export default function EditorWindowPage() {
  useDocumentMenu()
  const [visualEditor, setVisualEditor] = useState<Editor | null>(null)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const toggleOutline = useCallback(() => setOutlineOpen(open => !open), [])
  const t = useTranslations('editorWindow')
  const tEditor = useTranslations('editor')
  const locale = useLocale()
  const [session, setSession] = useState<EditorWindowSession | null>(null)
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const system = useDesktopTitleBar()
  const [alwaysOnTop, setAlwaysOnTop] = useState(false)
  const [pluginSettingsReady, setPluginSettingsReady] = useState(false)
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false)
  const closingRef = useRef(false)
  const sessionRef = useRef<EditorWindowSession | null>(null)
  const contentRef = useRef('')
  const savedContentRef = useRef('')
  const diskStateRef = useRef<EditorTextSaveState>({ content: '' })
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const saveGenerationRef = useRef(0)
  const savingRef = useRef(false)

  const queueSave = useCallback((nextContent: string) => {
    const currentSession = sessionRef.current
    if (!currentSession) return
    const generation = ++saveGenerationRef.current
    savingRef.current = true
    setSaving(true)
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (nextContent === savedContentRef.current) return
        const recoveryPath = await saveEditorText({ path: currentSession.absolutePath }, nextContent, diskStateRef.current)
        savedContentRef.current = nextContent
        if (contentRef.current === nextContent) setDirty(false)
        setError(recoveryPath
          ? tEditor('externalSave.description', { fileName: recoveryPath.split(/[\\/]/).pop() || recoveryPath })
          : '')
      })
      .catch(reason => {
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (saveGenerationRef.current === generation) {
          savingRef.current = false
          setSaving(false)
        }
      })
  }, [tEditor])

  const handleContentChange = useCallback((nextContent: string) => {
    contentRef.current = nextContent
    setDirty(nextContent !== savedContentRef.current)
    useArticleStore.setState({ currentArticle: nextContent })
    queueSave(nextContent)
  }, [queueSave])

  const closeWindow = useCallback(async () => {
    const currentSession = sessionRef.current
    if (!currentSession || closingRef.current) return
    if (!prepareActiveEditorDeactivation()) return
    closingRef.current = true
    queueSave(contentRef.current)
    await saveQueueRef.current
    if (savedContentRef.current !== contentRef.current) {
      closingRef.current = false
      setDiscardDialogOpen(true)
      return
    }
    await removeEditorWindowSession(currentSession.id)
    await getCurrentWindow().destroy()
  }, [queueSave])

  const discardAndClose = useCallback(async () => {
    const currentSession = sessionRef.current
    if (!currentSession) return
    closingRef.current = true
    await removeEditorWindowSession(currentSession.id)
    await getCurrentWindow().destroy()
  }, [])

  // Detached windows do not mount the main layout that hydrates editor preferences.
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void Store.load('store.json').then(async store => {
      type Tool = keyof typeof defaultEditorTools
      const pending = new Set(Object.keys(defaultEditorTools) as Tool[])
      const stop = await store.onChange((key, value) => {
        if (disposed || !Object.hasOwn(defaultEditorTools, key)) return
        const name = key as Tool
        pending.delete(name)
        useSettingStore.setState({ [name]: typeof value === 'boolean' ? value : defaultEditorTools[name] })
      })
      if (disposed) return stop()
      unlisten = stop
      const values = await Promise.all(Array.from(pending, async key => [key, await store.get<boolean>(key)] as const))
      if (disposed) return
      const initial: Partial<typeof defaultEditorTools> = {}
      for (const [key, value] of values) {
        if (pending.has(key) && typeof value === 'boolean') initial[key] = value
      }
      useSettingStore.setState(initial)
    }).catch(error => console.error('Failed to load editor preferences', error))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let removeListener: (() => void) | undefined
    void listen<boolean>(DEVELOPER_MODE_CHANGED_EVENT, (event) => {
      useSettingStore.setState({ developerMode: event.payload === true })
    }).then(async (unlisten) => {
      removeListener = unlisten
      const store = await Store.load('store.json')
      const developerMode = await store.get<boolean>('developerMode') === true
      if (!disposed) {
        useSettingStore.setState({ developerMode })
        setPluginSettingsReady(true)
      }
    }).catch(() => {
      if (!disposed) setPluginSettingsReady(true)
    })
    return () => {
      disposed = true
      removeListener?.()
    }
  }, [])

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('session')
    const session = id ? loadEditorWindowSession(id) : Promise.resolve(null)
    void session.then(async storedSession => {
      if (!storedSession) {
        setError(t('missing'))
        return
      }
      setRuntimeWorkspaceRoot(storedSession.workspaceRoot, storedSession.workspaceIsCustom ?? true)
      const initialContent = await readTextFile(storedSession.absolutePath)
      sessionRef.current = storedSession
      contentRef.current = initialContent
      savedContentRef.current = initialContent
      diskStateRef.current = { content: initialContent }
      useArticleStore.setState({
        activeFilePath: storedSession.absolutePath,
        currentArticle: initialContent,
        loading: false,
        readFilePath: storedSession.absolutePath,
        openTabs: [storedSession.tab],
        activeTabId: storedSession.tab.id,
      })
      setSession(storedSession)
      setContent(initialContent)
    }).catch(async reason => {
      if (id) await removeEditorWindowSession(id).catch(() => undefined)
      setError(reason instanceof Error ? reason.message : String(reason))
    })

    const editorWindow = getCurrentWindow()
    let removeCloseListener: (() => void) | undefined
    void editorWindow.onCloseRequested(event => {
      event.preventDefault()
      if (sessionRef.current) void closeWindow()
      else void editorWindow.destroy()
    }).then(unlisten => {
      removeCloseListener = unlisten
    })
    return () => removeCloseListener?.()
  }, [closeWindow, t])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      queueSave(contentRef.current)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [queueSave])

  useEffect(() => {
    if (!session) return
    const status = saving ? ` · ${t('saving')}` : dirty ? ` · ${t('unsaved')}` : ''
    void getCurrentWindow().setTitle(`${session.tab.name}${status}`).catch(error => {
      console.error('Failed to update editor window title:', error)
    })
  }, [dirty, saving, session, t])

  const toggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop
    await getCurrentWindow().setAlwaysOnTop(next)
    setAlwaysOnTop(next)
  }, [alwaysOnTop])

  if (!session || content === null) {
    return (
      <main className="flex h-screen flex-col bg-background">
        <WindowTitleBar system={system}>
          <div className="flex-1 self-stretch" data-tauri-drag-region />
        </WindowTitleBar>
        <div className="flex flex-1 items-center justify-center p-8">
          {error ? <span className="text-sm text-destructive">{error}</span> : <Spinner />}
        </div>
      </main>
    )
  }

  return (
    <main className="flex h-screen min-h-0 flex-col overflow-hidden bg-background">
      <WindowTitleBar system={system}>
        {system === 'macos' ? (
          <div className="min-w-0 flex-1 self-stretch" data-tauri-drag-region />
        ) : (
          <span className="min-w-0 flex-1 truncate pl-2 text-center text-xs text-muted-foreground" title={session.absolutePath} data-tauri-drag-region>
            {session.tab.name}{saving ? ` · ${t('saving')}` : dirty ? ` · ${t('unsaved')}` : ''}
          </span>
        )}
        <div className="flex items-center gap-0.5 px-1">
          <Button variant="ghost" size="icon-sm" onClick={() => void toggleAlwaysOnTop()} aria-label={alwaysOnTop ? t('unpin') : t('pin')}>
            {alwaysOnTop ? <PinOff /> : <Pin />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t('more')}><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => emitter.emit('editor-reload-from-disk', { path: session.absolutePath })}>
                  {tEditor('diskReload.action')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void toggleAlwaysOnTop()}>
                  {alwaysOnTop ? t('unpin') : t('pin')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => void closeWindow()}>{t('close')}</DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </WindowTitleBar>

      {error && <div className="border-b px-3 py-2 text-xs text-destructive">{error}</div>}
      <div className="flex min-h-0 flex-1">
        <LazyTipTapEditor
          initialContent={content}
          diskBinding={{
            state: diskStateRef,
            isSaving: () => savingRef.current || closingRef.current || savedContentRef.current !== contentRef.current,
            onReload: next => {
              savedContentRef.current = next
              contentRef.current = next
              setContent(next)
              setDirty(false)
              setError('')
            },
          }}
          onChange={handleContentChange}
          activeFilePath={session.absolutePath}
          onVisualEditorChange={setVisualEditor}
          outlineInLayout
          outlineOpen={outlineOpen && !!visualEditor}
          onToggleOutline={toggleOutline}
          applyLayoutPreferences
          isActive
          standalone
        />
        {visualEditor && outlineOpen && (
          <Outline editor={visualEditor} isOpen documentKey={session.absolutePath} />
        )}
      </div>
      <PluginHostBridge
        ready={pluginSettingsReady && Boolean(session)}
        locale={locale}
        surface="editor-window"
      />
      <PluginCommandPalette />
      <AlertDialog
        open={discardDialogOpen}
        onOpenChange={open => {
          setDiscardDialogOpen(open)
          if (!open) closingRef.current = false
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('discardCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void discardAndClose()}>{t('discardConfirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
