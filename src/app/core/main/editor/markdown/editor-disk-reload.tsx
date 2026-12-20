'use client'

import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslations } from 'next-intl'
import { dirname, join } from '@tauri-apps/api/path'
import { save } from '@tauri-apps/plugin-dialog'
import { exists, readFile, watch, writeTextFile } from '@tauri-apps/plugin-fs'
import { toast } from 'sonner'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { checkIsTauri, isMobileDevice } from '@/lib/check'
import {
  editorPathsReferToSameFile,
  getCurrentEditorWorkspaceRoot,
  getEditorPathMutationRevision,
  workspaceRootsReferToSameLocation,
} from '@/lib/editor-deactivation'
import type { EditorTextSaveState } from '@/lib/editor-text-save'
import emitter, { type Events } from '@/lib/emitter'
import { getPathName } from '@/lib/path'
import { getFilePathOptions, isAbsoluteFsPath } from '@/lib/workspace'
import useArticleStore, { isArticleDiskReloadBlocked } from '@/stores/article'
import useSettingStore from '@/stores/setting'

export interface EditorDiskBinding {
  state: RefObject<EditorTextSaveState | null>
  isSaving?: () => boolean
  onReload: (content: string, state: EditorTextSaveState) => void
}

interface DiskReloadProps {
  path: string
  active: boolean
  ready: boolean
  collaborating: boolean
  binding: EditorDiskBinding
  getContent: () => string
  canReplace: () => boolean
  replace: (content: string) => boolean
}

type ReloadRequest = 'auto' | 'manual' | 'confirm'

// A tab can move to a different editor group. Keep its choice for this
// particular disk version only, and release it with the tab's save state.
const ignoredVersions = new WeakMap<EditorTextSaveState, string>()

async function readSnapshot(file: Awaited<ReturnType<typeof getFilePathOptions>>) {
  const bytes = await readFile(file.path, { baseDir: file.baseDir })
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text.includes('\0')) throw new Error('Not a text file')
  return text
}

// Mobile and detached editors have no workspace watcher. Watch the parent
// directory so an atomic rename over the file does not invalidate the watch.
async function watchDocument(path: string, changed: () => void) {
  const target = isAbsoluteFsPath(path) ? path : await join(await getCurrentEditorWorkspaceRoot(), path)
  return watch(await dirname(target), event => {
    if (typeof event.type !== 'string' && ('access' in event.type
      || ('modify' in event.type && event.type.modify.kind === 'metadata'
        && event.type.modify.mode === 'access-time'))) return
    if (event.paths.some(changedPath => editorPathsReferToSameFile(changedPath, target))) changed()
  }, { recursive: false, delayMs: 300 })
}

export function EditorDiskReload(props: DiskReloadProps) {
  const { path, active, collaborating } = props
  const t = useTranslations('editor.diskReload')
  const workspacePath = useSettingStore(state => state.workspacePath)
  const loading = useArticleStore(state => active && (state.loading || state.isPulling || state.justPulledFile))
  const ready = props.ready && !loading
  const [notice, setNotice] = useState<string | null>(null)
  const [copyName, setCopyName] = useState('')
  const [missing, setMissing] = useState(false)
  const [checking, setChecking] = useState(false)
  const latest = useRef({ ...props, notice })
  const request = useRef<((mode: ReloadRequest | 'keep') => void) | null>(null)
  useLayoutEffect(() => { latest.current = { ...props, notice } })

  if (useInputsChanged([active, collaborating, path, ready, t, workspacePath])) {
    setChecking(false)
    setMissing(false)
  }

  useEffect(() => {
    if (!active || !path || !checkIsTauri()) return
    let disposed = false
    let sequence = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let unwatch: (() => void) | undefined
    const isCurrent = () => !disposed && latest.current.active && latest.current.path === path
      && useSettingStore.getState().workspacePath === workspacePath
      && useArticleStore.getState().activeFilePath === path

    const scheduleCheck = (eventRoot?: string, movedTo?: string) => {
      if (document.hidden || !isCurrent() || collaborating) return
      clearTimeout(timer)
      timer = setTimeout(() => void check('auto', eventRoot, movedTo), 250)
    }
    const schedule = () => scheduleCheck()
    const check = async (mode: ReloadRequest, eventRoot?: string, movedTo?: string) => {
      if (!isCurrent()) return
      const manual = mode !== 'auto'
      const id = ++sequence
      const current = () => id === sequence && isCurrent()
      const busy = () => {
        if (manual) toast.info(t('busy'))
      }
      if (collaborating) {
        if (manual) toast.info(t('collaborating'))
        return
      }
      const state = latest.current.binding.state.current
      if (!state || !ready) return busy()
      const baseline = state.content
      const proposed = latest.current.notice
      if (manual) setChecking(true)
      try {
        const root = await getCurrentEditorWorkspaceRoot()
        if (!current() || (eventRoot && !workspaceRootsReferToSameLocation(root, eventRoot))) return
        const revision = getEditorPathMutationRevision(path, root)
        const file = await getFilePathOptions(path)
        if (!current()) return
        if (!await exists(file.path, { baseDir: file.baseDir })) {
          if (!current() || latest.current.binding.state.current !== state) return
          setMissing(true)
          setNotice(null)
          if (!movedTo || state.recovery || !/\.(md|markdown|txt)$/i.test(movedTo)) return
          const target = await getFilePathOptions(movedTo)
          const next = await readSnapshot(target)
          const article = useArticleStore.getState()
          const editor = latest.current
          if (!current() || !editor.ready || editor.collaborating || editor.binding.isSaving?.()
            || editor.binding.state.current !== state || next !== baseline || editor.getContent() !== baseline
            || !editor.canReplace() || isArticleDiskReloadBlocked(path, root) || isArticleDiskReloadBlocked(movedTo, root)
            || article.openTabs.some(tab => tab.path === movedTo)
            || getEditorPathMutationRevision(path, root) !== revision) return
          await article.syncOpenTabsForPathChange(path, movedTo, false)
          if (useArticleStore.getState().activeFilePath === movedTo) toast.info(t('followed', { path: movedTo }))
          return
        }
        if (!current()) return
        setMissing(false)
        const content = await readSnapshot(file)
        if (!current() || latest.current.binding.state.current !== state) return
        const recovery = state.recovery
        setCopyName(recovery ? getPathName(recovery.path) : '')
        if (content === state.content && !recovery) {
          ignoredVersions.delete(state)
          setNotice(null)
          if (manual) toast.info(t('unchanged'))
          return
        }
        if (!manual && ignoredVersions.get(state) === content) {
          setNotice(null)
          return
        }
        if (mode === 'confirm' && proposed !== content) {
          setNotice(content)
          toast.info(t('changedAgain'))
          return
        }

        // A conflict copy remains the target of subsequent edits until explicitly reloaded.
        const expected = recovery?.content ?? baseline
        // An in-app generator can display the text before it finishes writing it.
        const alreadyDisplayed = !recovery && latest.current.getContent() === content
        const stable = () => {
          const editor = latest.current
          const article = useArticleStore.getState()
          return current() && editor.ready && !editor.collaborating
            && !article.loading && !article.isPulling && !article.justPulledFile
            && !isArticleDiskReloadBlocked(path, root) && !editor.binding.isSaving?.()
            && editor.binding.state.current === state && state.content === baseline
            && state.recovery === recovery && (state.recovery?.content ?? state.content) === expected
            && getEditorPathMutationRevision(path, root) === revision
            && editor.canReplace() && editor.getContent() === (alreadyDisplayed ? content : expected)
        }
        if (!stable()) {
          if (!alreadyDisplayed) setNotice(content)
          busy()
          return
        }
        if (!alreadyDisplayed && mode !== 'confirm' && (recovery || proposed !== null)) {
          setNotice(content)
          return
        }

        // Some editors truncate and append in separate writes. Recheck both
        // versions without draining any of NoteGen's pending edits.
        await new Promise<void>(resolve => setTimeout(resolve, 180))
        if (!current()) return
        if (recovery) {
          const savedCopy = await readSnapshot({ ...file, path: recovery.path }).catch(() => null)
          if (!current()) return
          if (savedCopy !== expected) {
            toast.error(t('copyUnavailable'))
            return
          }
        }
        const next = await readSnapshot(file)
        if (!current() || latest.current.binding.state.current !== state) return
        if (next !== content) {
          if (manual) {
            setNotice(next)
            toast.info(t('changedAgain'))
          } else {
            schedule()
          }
          return
        }
        if (!alreadyDisplayed && mode !== 'confirm' && !content.trim()) {
          setNotice(content)
          return
        }
        if (!stable() || (!alreadyDisplayed && !latest.current.replace(content))) {
          if (latest.current.binding.state.current === state && state.content !== content) setNotice(content)
          busy()
          return
        }
        // No await between the final guard, editor transaction and cache update.
        const accepted = { content }
        latest.current.binding.state.current = accepted
        latest.current.binding.onReload(content, accepted)
        useArticleStore.getState().setCurrentArticle(content)
        setNotice(null)
        if (manual) toast.success(t('reloaded'))
      } catch {
        if (current() && (manual || eventRoot)) toast.error(t('failed'), { id: `disk-reload-failed:${path}` })
      } finally {
        if (current()) setChecking(false)
      }
    }

    const changed = ({ path: changedPath, workspaceRoot, movedTo }: Events['editor-disk-change']) => {
      if (editorPathsReferToSameFile(changedPath, path, workspaceRoot)) scheduleCheck(workspaceRoot, movedTo)
    }
    const manualReload = (event: Events['editor-reload-from-disk']) => {
      if (event.path === path) request.current?.('manual')
    }
    const preserved = (event: Events['editor-external-change-preserved']) => {
      if (event.path === path) schedule()
    }
    request.current = mode => {
      clearTimeout(timer)
      if (mode === 'keep') {
        sequence++
        const { binding, notice } = latest.current
        if (binding.state.current && notice !== null) ignoredVersions.set(binding.state.current, notice)
        setNotice(null)
        return
      }
      void check(mode)
    }
    emitter.on('editor-reload-from-disk', manualReload)
    emitter.on('editor-disk-change', changed)
    emitter.on('editor-external-change-preserved', preserved)
    window.addEventListener('focus', schedule)
    window.addEventListener('pageshow', schedule)
    document.addEventListener('visibilitychange', schedule)
    if (ready && !collaborating && (isAbsoluteFsPath(path) || isMobileDevice())) {
      void watchDocument(path, schedule).then(stop => {
        if (disposed) stop()
        else unwatch = stop
      }).catch(() => { /* Focus and manual checks remain available. */ })
    }
    if (ready) schedule()
    return () => {
      disposed = true
      request.current = null
      clearTimeout(timer)
      unwatch?.()
      emitter.off('editor-reload-from-disk', manualReload)
      emitter.off('editor-disk-change', changed)
      emitter.off('editor-external-change-preserved', preserved)
      window.removeEventListener('focus', schedule)
      window.removeEventListener('pageshow', schedule)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [active, collaborating, path, ready, t, workspacePath])

  async function saveCopy() {
    const text = latest.current.getContent()
    try {
      const target = await save({ defaultPath: getPathName(path) })
      if (!target) return
      await writeTextFile(target, text, { createNew: true })
      toast.success(t('copySaved'))
    } catch { toast.error(t('copyFailed')) }
  }

  if (!active || collaborating) return null
  if (missing) return (
    <Alert variant="warning" className="shrink-0 rounded-none border-x-0">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span className="mr-auto">{t('missing')}</span>
        <Button type="button" size="sm" variant="outline" onClick={saveCopy}>{t('saveCopy')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => emitter.emit('editor-close-missing-file', { path })}>{t('closeTab')}</Button>
      </AlertDescription>
    </Alert>
  )
  if (notice === null) return null
  return (
    <Alert variant="warning" className="max-h-[40%] shrink-0 overflow-auto rounded-none border-x-0">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-52">
          <span>{notice.trim() ? t('changed') : t('empty')}</span>
          {copyName && <div className="truncate" title={copyName}>{t('copy', { fileName: copyName })}</div>}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button type="button" size="sm" variant="ghost" disabled={checking} onClick={() => request.current?.('keep')}>
            {t('keep')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => request.current?.('confirm')}>
            {checking && <Spinner data-icon="inline-start" />}
            {t('reload')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}
