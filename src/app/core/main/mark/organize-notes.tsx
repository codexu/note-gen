'use client'

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import dynamic from 'next/dynamic'
import dayjs from 'dayjs'
import emitter from '@/lib/emitter'
import { useLocale, useTranslations } from 'next-intl'
import { usePathname, useRouter } from 'next/navigation'
import { Store } from '@tauri-apps/plugin-store'
import { toast } from 'sonner'
import { ArrowLeft, ChevronDown, FileText, Info, RotateCcw, Save, Settings2, Sparkles, Square, X } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import type { Mark } from '@/db/marks'
import { getTagPickerData } from '@/db/tags'
import { imageToken, streamOrganizedNote, type OrganizeRequest, type OrganizeRun } from '@/lib/ai/organize'
import { OrganizeInputLimit, OrganizeOutputLimit, type OrganizeProgress } from '@/lib/ai/organize-batches'
import { parseContextOverflowError } from '@/lib/ai/model-capacity'
import type { ChatUiDomainOptions } from '@/lib/chat-ui/domain'
import { matchesTagRules, type TagRules } from '@/lib/record-tags'
import { NO_TRANSCRIPTION_MESSAGE } from '@/lib/speech/transcription-fallback'
import { getTemplateRangeLabel, getTemplateRangeOptions } from '@/lib/template-range-utils'
import { cn } from '@/lib/utils'
import { isAbsoluteFsPath } from '@/lib/workspace'
import { captureWikiWorkspaceGuard } from '@/lib/wiki/context'
import useArticleStore from '@/stores/article'
import useMarkStore from '@/stores/mark'
import { useSidebarStore } from '@/stores/sidebar'
import useSettingStore, { GenTemplateRange, type GenTemplate } from '@/stores/setting'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import {
  getDesktopOnboardingWorkspaceIdentity, useDesktopOnboardingStore, type OrganizeNoteOnboardingAttempt,
} from '@/stores/desktop-onboarding'
import { getImageRecordStatus, isImageRecord } from './image-record-status'
import { MARK_TYPE_OPTIONS } from './mark-type-meta'
import { Choice, OrganizeTagPicker, OutputFields, RecordChoices } from './organize-fields'
import { captureScope, loadPagedScope, expandTagScope, hasMaterial, inRange, readScope, resolveImage, sameRecord, type OrganizeScope } from './organize-records'
import { captureAnchor, captureAppend, confirmInsertion, openOrganizeFile, saveDraft, undoSave, type Change, type OrganizeFile, type Target, type Workspace } from './organize-save'

const OrganizeDraftEditor = dynamic(
  () => import('../editor/markdown/organize-draft-editor').then(module => module.OrganizeDraftEditor),
  { ssr: false, loading: () => <Spinner className="m-auto" /> },
)

export interface OrganizeNotesHandle {
  openOrganize: (attempt?: OrganizeNoteOnboardingAttempt) => void
}

type Session = {
  scope: OrganizeScope
  workspace: Workspace
  records: Mark[]
  tagPicker: Awaited<ReturnType<typeof getTagPickerData>>
  anchor: ReturnType<typeof captureAnchor>
  template?: GenTemplate
  folder: string
  practice?: OrganizeNoteOnboardingAttempt
  mobile: boolean
}

type Draft = { request: OrganizeRequest; text: string }
const NO_TEMPLATE = '__no_template__'

// A provider prompt or asset download can outlive the aborted generation.
async function untilStopped<T>(promise: Promise<T>, signal: AbortSignal) {
  let stop: () => void
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
  })
  try {
    return await Promise.race([promise, stopped])
  } finally {
    signal.removeEventListener('abort', stop!)
  }
}

function cancelPractice(attempt?: OrganizeNoteOnboardingAttempt) {
  const state = useDesktopOnboardingStore.getState()
  if (attempt && state.attempt?.id === attempt.id) state.cancelAttempt()
}

export const OrganizeNotes = forwardRef<OrganizeNotesHandle>(function OrganizeNotes(_, ref) {
  const pathname = usePathname()
  const [session, setSession] = useState<Session>()
  const [opening, setOpening] = useState<{ practice?: OrganizeNoteOnboardingAttempt }>()
  const sequence = useRef(0)
  const t = useTranslations()
  useEffect(() => () => { sequence.current++ }, [])

  useImperativeHandle(ref, () => ({
    async openOrganize(practice?: OrganizeNoteOnboardingAttempt) {
      if (session || opening) return
      const id = ++sequence.current
      const mobile = pathname.startsWith('/mobile/')
      const global = mobile && pathname.replace(/\/$/, '') !== '/mobile/record'
      const scope = captureScope(global, mobile, practice?.recordId)
      if (!practice && !global && (useMarkStore.getState().trashState || (scope.selecting && !scope.ids.length))) {
        const message = scope.selecting ? t('record.chat.note.noRecordsSelected') : t('record.chat.note.noRecordsInRange')
        toast.error(scope.hidden ? t('record.chat.note.hidden', { count: scope.hidden }) : message)
        return
      }
      const current = captureWikiWorkspaceGuard()
      const anchor = captureAnchor()
      const path = useArticleStore.getState().activeFilePath
      const folder = !practice && !isAbsoluteFsPath(path) && !path.includes('://') && path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      setOpening({ practice })
      try {
        await loadPagedScope(scope)
        const store = await Store.load('store.json')
        const [identity, records, tagPicker, last, templates] = await Promise.all([
          getDesktopOnboardingWorkspaceIdentity(), readScope(scope), getTagPickerData(),
          store.get<string>('lastOrganizeTemplateId'), store.get<GenTemplate[]>('templateList'),
        ])
        if (sequence.current !== id) return
        if (!current() || (practice && (practice.workspaceId !== identity || useDesktopOnboardingStore.getState().attempt?.id !== practice.id))) {
          throw new Error('WORKSPACE_CHANGED')
        }
        if (!records.length && (!scope.list || scope.selecting)) throw new Error('EMPTY')
        const template = practice ? undefined : (templates ?? useSettingStore.getState().templateList)
          .find(item => item.status !== false && item.id === last)
        setSession({ scope, records, tagPicker, template, anchor, folder,
          workspace: { identity, current }, practice, mobile })
      } catch (error) {
        if (sequence.current !== id) return
        cancelPractice(practice)
        const code = error instanceof Error ? error.message : ''
        toast.error(code === 'EMPTY' ? t('record.chat.note.noRecordsInRange')
          : code === 'UNSAVED_RECORD' ? t('record.chat.note.unsavedRecord') : t('record.mark.toolbar.organizeError'))
      } finally {
        if (sequence.current === id) setOpening(undefined)
      }
    },
  }), [session, opening, pathname, t])

  if (opening) return <Dialog open onOpenChange={() => { sequence.current++; cancelPractice(opening.practice); setOpening(undefined) }}>
    <DialogContent><DialogTitle className="flex items-center gap-2"><Spinner />{t('record.chat.note.preparing')}</DialogTitle></DialogContent>
  </Dialog>
  return session ? <Organizer session={session} close={() => {
    cancelPractice(session.practice)
    setSession(undefined)
  }} /> : null
})

function Organizer({ session, close }: { session: Session; close: () => void }) {
  const { workspace, practice, mobile, anchor } = session
  const { tags, options: tagOptions, total: tagTotal } = session.tagPicker
  const [scope, setScope] = useState(session.scope)
  const t = useTranslations('record.chat.note')
  const all = useTranslations()
  const locale = useLocale()
  const router = useRouter()
  const primaryModel = useSettingStore(state => state.primaryModel)
  const templates = useSettingStore(state => state.templateList)
  const [page, setPage] = useState<'choose' | 'custom' | 'preview'>('choose')
  const [customized, setCustomized] = useState(false)
  const [showOutput, setShowOutput] = useState(false)
  const [records, setRecords] = useState(session.records)
  const [checked, setChecked] = useState(() => new Set(scope.global ? [] : records.map(record => record.id)))
  const manualChecks = useRef(false)
  const [range, setRange] = useState(GenTemplateRange.All)
  const [types, setTypes] = useState<Mark['type'][]>([])
  const [selectedTags, setSelectedTags] = useState<string[]>(() => {
    const current = tags.find(tag => tag.id === scope.filters.tagId)
    return scope.list && !scope.selecting && current ? [current.name] : []
  })
  const tagRules = useMemo<TagRules | undefined>(() => selectedTags.length
    ? { include: selectedTags, exclude: [], match: 'any' } : undefined, [selectedTags])
  const [template, setTemplate] = useState(session.template)
  const [content, setContent] = useState(template?.content ?? '')
  const [templateName, setTemplateName] = useState('')
  const [title, setTitle] = useState('')
  const [instructions, setInstructions] = useState('')
  const [includeImages, setIncludeImages] = useState(true)
  const [references, setReferences] = useState(true)
  const [removeThinking, setRemoveThinking] = useState(true)
  const [mode, setMode] = useState<Target['mode']>('new')
  const [folder, setFolder] = useState(session.folder)
  const [append, setAppend] = useState<Extract<Target, { mode: 'append' }>>()
  const [options, setOptions] = useState<ChatUiDomainOptions>()
  const [pickerFailed, setPickerFailed] = useState(false)
  const [busy, setBusy] = useState<'generating' | 'saving' | 'target' | 'template' | 'tags'>()
  const [draft, setDraft] = useState<Draft>()
  const [partial, setPartial] = useState<Draft>()
  const [writingFile, setWritingFile] = useState(false)
  const [stream, setStream] = useState('')
  const [source, setSource] = useState(false)
  const fallbackToSource = useCallback(() => setSource(true), [])
  const editorPane = useRef<HTMLElement>(null)
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState('')
  const [lengthIssue, setLengthIssue] = useState<{ request: OrganizeRequest; prompt: boolean }>()
  const [progress, setProgress] = useState<OrganizeProgress>()
  const [paused, setPaused] = useState<OrganizeRun>()
  const [discard, setDiscard] = useState(false)
  const [invalidated, setInvalidated] = useState(false)
  const [missing, setMissing] = useState<{ records: Mark[]; ids: number[] }>()
  const [pending, setPending] = useState<Change>()
  const controller = useRef<AbortController | null>(null)
  const mobileListDetached = useRef(false)
  const saving = useRef(false)
  const alive = useRef(true)
  const generating = busy === 'generating'
  const choosing = page === 'choose'
  const preview = page === 'preview' && !writingFile
  const available = templates.filter(item => item.status !== false)
  const target: Target | undefined = mode === 'new' ? { mode, folder }
    : mode === 'append' ? append : anchor && { mode, anchor }

  useEffect(() => {
    if (!preview) return
    if (!mobile) emitter.emit('organize-editor-visible', true)
    const frame = requestAnimationFrame(() => editorPane.current?.focus({ preventScroll: true }))
    return () => {
      cancelAnimationFrame(frame)
      if (!mobile) emitter.emit('organize-editor-visible', false)
    }
  }, [preview, mobile])

  useEffect(() => {
    alive.current = true
    const unsubscribe = useSettingStore.subscribe(() => {
      if (!workspace.current()) {
        setInvalidated(true)
        controller.current?.abort()
      }
    })
    return () => {
      alive.current = false
      unsubscribe()
      controller.current?.abort()
    }
  }, [workspace])

  useEffect(() => {
    if (!practice) return
    return useDesktopOnboardingStore.subscribe(state => {
      if (state.attempt?.id !== practice.id && !saving.current) close()
    })
  }, [practice, close])

  useEffect(() => {
    if (!showOutput || options || invalidated || pickerFailed || practice) return
    let disposed = false
    void import('@/lib/chat-ui/domain').then(module => module.loadChatUiDomainOptions(['NotePicker', 'FolderPicker']))
      .then(result => { if (!disposed && workspace.current()) setOptions(result) })
      .catch(() => { if (!disposed) setPickerFailed(true) })
    return () => { disposed = true }
  }, [showOutput, options, invalidated, workspace, pickerFailed, practice])

  const invalid = useMemo(() => {
    const labels = {
      pending: all('record.capture.screenshotRecognitionPending'), failed: all('record.capture.screenshotRecognitionFailed'),
      noText: all('record.capture.screenshotNoText'), savedOnly: all('record.capture.screenshotSavedOnly'),
    }
    const emptyTranscripts = new Set([NO_TRANSCRIPTION_MESSAGE, all('recording.noContentDetected'),
      all('recording.transcriptionError'), all('recording.pendingTranscription')])
    return new Set(records.filter(record => !hasMaterial(record)
      || (record.type === 'recording' && emptyTranscripts.has(record.content?.trim() || ''))
      || (isImageRecord(record) && !record.content?.trim() && getImageRecordStatus(record, labels))).map(record => record.id))
  }, [records, all])
  const visible = useMemo(() => records.filter(record =>
    inRange(record, range, scope.filters.now) && (!types.length || types.includes(record.type))
    && (!tagRules || matchesTagRules(record, tagRules, tags))),
  [records, range, types, tagRules, tags, scope])
  const selected = useMemo(() => visible.filter(record => checked.has(record.id) && !invalid.has(record.id)),
    [visible, checked, invalid])
  const skipped = visible.filter(record => invalid.has(record.id)).length
  const hidden = scope.hidden + (scope.list ? scope.ids.length - records.length : 0)
  const scopeText = scope.list ? [
    scope.selecting && t('organizeSelected', { count: records.length }),
    scope.filters.search.trim(), ...scope.filters.selectedTypes.map(type => all(`record.mark.type.${type}`)),
    scope.filters.timePreset !== 'all' && all(`record.mark.toolbar.filter.timeOptions.${scope.filters.timePreset}`),
  ].filter(Boolean).join(' · ') : ''
  const reason = !primaryModel ? all('record.chat.input.placeholder.noPrimaryModel')
    : !visible.length ? t('noRecordsInRange') : skipped === visible.length ? t('noMaterial')
    : !selected.length ? t('noRecordsSelected') : ''
  const generatingDisabled = Boolean(reason || invalidated || busy || pending)

  function changeChecked(ids: Set<number>) {
    manualChecks.current = true
    setChecked(ids)
  }

  async function changeTags(paths: string[]) {
    if (busy || invalidated || practice) return
    if (!scope.list || scope.selecting || scope.acrossTags) {
      setSelectedTags(paths)
      return
    }
    setBusy('tags')
    setNotice('')
    try {
      const expanded = await expandTagScope(scope, tags)
      const identity = await getDesktopOnboardingWorkspaceIdentity()
      if (!alive.current) return
      if (!workspace.current() || identity !== workspace.identity) {
        setInvalidated(true)
        return
      }
      setScope(expanded.scope)
      setRecords(expanded.records)
      if (!manualChecks.current) {
        const original = new Set(scope.ids)
        setChecked(ids => new Set(expanded.scope.ids.filter(id => !original.has(id) || ids.has(id))))
      }
      setSelectedTags(paths)
    } catch {
      setNotice(all('record.mark.toolbar.organizeError'))
    } finally {
      setBusy(undefined)
    }
  }

  function chooseTemplate(item?: GenTemplate) {
    setTemplate(item)
    setContent(item?.content ?? '')
    if (!practice) void Store.load('store.json').then(store => store.set('lastOrganizeTemplateId', item?.id ?? NO_TEMPLATE))
      .catch(() => setNotice(t('templateError')))
  }

  async function saveTemplate() {
    if (busy || !templateName.trim() || !content.trim()) return
    setBusy('template')
    try {
      const item = { id: crypto.randomUUID(), title: templateName.trim(), content, range, status: true }
      const settings = useSettingStore.getState()
      await settings.setTemplateList([...settings.templateList, item])
      chooseTemplate(item)
      setTemplateName('')
      setNotice(t('templateSaved'))
    } catch { setNotice(t('templateError')) }
    finally { setBusy(undefined) }
  }

  async function chooseAppend(path: string) {
    setAppend(undefined)
    if (!path) return
    setBusy('target')
    setNotice('')
    try {
      const result = await captureAppend(path, workspace)
      if (result.mode === 'append') setAppend(result)
    } catch { setNotice(t('targetChanged')) }
    finally { setBusy(undefined) }
  }

  async function confirmScope(snapshot: Mark[], signal: AbortSignal) {
    signal.throwIfAborted()
    const latest = await readScope(scope, snapshot.map(record => record.id), tagRules, mobileListDetached.current)
    const identity = await getDesktopOnboardingWorkspaceIdentity()
    signal.throwIfAborted()
    if (!workspace.current() || identity !== workspace.identity
      || (practice && useDesktopOnboardingStore.getState().attempt?.id !== practice.id)) throw new Error('WORKSPACE_CHANGED')
    if (snapshot.length === latest.length && snapshot.every((record, i) => sameRecord(record, latest[i]))) return

    // Changed records require a new explicit check. Never extend the original candidate set.
    const byId = new Map(latest.map(item => [item.id, item]))
    const changed = new Set(snapshot.filter(item => !sameRecord(item, byId.get(item.id))).map(item => item.id))
    setRecords(items => items.flatMap(item => {
      if (!changed.has(item.id)) return [item]
      const next = byId.get(item.id)
      return next && next.sourceId === item.sourceId ? [next] : []
    }))
    setChecked(ids => new Set([...ids].filter(id => !changed.has(id))))
    if (customized) setPage('custom')
    throw new Error('RECORDS_CHANGED')
  }

  function customize() {
    setPaused(undefined)
    setLengthIssue(undefined)
    setCustomized(true)
    setShowOutput(true)
    setPage('custom')
  }

  async function generate(retry?: OrganizeRequest) {
    if (generatingDisabled || controller.current) return
    if (retry && (retry.records.length !== selected.length || retry.records.some((item, i) => !sameRecord(item, selected[i])))) {
      customize()
      setNotice(t('draftScopeChanged'))
      return
    }
    const job = new AbortController()
    setRevision(value => value + 1)
    setSource(false)
    controller.current = job
    setBusy('generating')
    setNotice('')
    setLengthIssue(undefined)
    setMissing(undefined)
    setStream('')
    const request: OrganizeRequest = retry ?? {
      model: primaryModel, locale, records: selected, template: content, title: title.trim(),
      instructions: instructions.trim(), references, removeThinking, images: new Map(),
    }
    const run: OrganizeRun = paused && paused.request === request ? paused : { request }
    const sourcesLabel = t('sources', { count: request.records.length })
    setPaused(undefined)
    let received = ''
    let file: OrganizeFile | undefined
    let writing = false
    let finalizing = false
    try {
      if (!retry && includeImages && selected.some(record => record.type === 'image')) {
        await confirmScope(selected, job.signal)
        const unavailable: number[] = []
        for (const record of selected) {
          if (record.type !== 'image') continue
          job.signal.throwIfAborted()
          const asset = await untilStopped(resolveImage(record), job.signal)
          if (asset) request.images.set(record.id, asset)
          else unavailable.push(record.id)
        }
        if (unavailable.length && (!missing || missing.records.length !== selected.length
          || selected.some((record, index) => !sameRecord(record, missing.records[index]))
          || unavailable.some(id => !missing.ids.includes(id)))) {
          setMissing({ records: selected, ids: unavailable })
          setNotice(t('imageMissing', { count: unavailable.length }))
          return
        }
      }
      job.signal.throwIfAborted()
      // Reuse completed batches only if the user kept the same inputs on retry.
      const prior = paused?.request
      if (paused && prior && !retry && prior.model === request.model && prior.locale === request.locale
        && prior.template === request.template && prior.instructions === request.instructions && prior.title === request.title
        && prior.references === request.references && prior.removeThinking === request.removeThinking
        && prior.records.length === request.records.length && prior.records.every((record, i) => sameRecord(record, request.records[i]))
        && prior.images.size === request.images.size && [...prior.images].every(([id, url]) => request.images.get(id) === url)) {
        run.batches = paused.batches
      }
      if (mode === 'new') {
        await confirmScope(request.records, job.signal)
        writing = true
        const fallback = `${all('record.mark.toolbar.organizeNotes')} ${dayjs().format('YYYY-MM-DD HH-mm-ss')}`
        file = await openOrganizeFile(folder, request.title, fallback, workspace, job)
        setWritingFile(true)
        if (useArticleStore.getState().activeFilePath === file.path) {
          if (mobile) {
            mobileListDetached.current = true
            router.replace('/mobile/writing')
          } else {
            emitter.emit('reveal-editor-panel', undefined)
            void useSidebarStore.getState().setLeftSidebarTab('files').catch(() => {})
          }
        }
      } else setPage('preview')
      let lastDisplay = 0
      const beforeSend = () => confirmScope(request.records, job.signal)
      const result = await untilStopped(streamOrganizedNote(run, job.signal, beforeSend, (text, final) => {
        if (final) received = text
        if (file) {
          if (final) file.update(text)
          return
        }
        const now = performance.now()
        const interval = text.length > 20000 ? 240 : 90
        if (alive.current && !job.signal.aborted && (!lastDisplay || now - lastDisplay > interval)) {
          lastDisplay = now
          setStream(text)
        }
      }, value => {
        if (alive.current && !job.signal.aborted) {
          // A rejected single pass may have already streamed a truncated response.
          if (received) file?.update('')
          received = ''
          lastDisplay = 0
          setStream('')
          setSource(false)
          setProgress(value)
        }
      }), job.signal)
      job.signal.throwIfAborted()
      let text = result.text.trim()
      if (result.joined && !file) setNotice(t('joinedBatches'))
      if (request.title) {
        text = /^#\s+/.test(text) ? text.replace(/^#\s+.+/, () => `# ${request.title}`) : `# ${request.title}\n\n${text}`
      }
      // Restore images omitted by the model before finalizing the note.
      request.records.forEach((record, index) => {
        const token = imageToken(index)
        if (request.images.has(record.id) && !text.includes(`(${token})`)) text += `\n\n![](${token})`
      })
      if (file) {
        finalizing = true
        const change = await saveDraft({ text, request }, { mode: 'new', folder }, workspace, sourcesLabel, file)
        const completed = file
        file = undefined
        await completed.close()
        saved(change, result.joined ? t('joinedBatches') : undefined)
        return
      }
      setDraft({ text, request })
      setSource(false)
      setPartial(undefined)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (writing) {
        let writeFailed = code === 'TARGET_CHANGED' || (!job.signal.aborted && (!file || finalizing))
        try { await file?.close({ request, sourcesLabel }) } catch { writeFailed = true }
        if (!alive.current) return
        if (!workspace.current() || code === 'WORKSPACE_CHANGED') {
          close()
          return
        }
        if (job.signal.aborted || writeFailed || received.trim()) {
          if (writeFailed) toast.error(t('fileWriteFailed'))
          else if (job.signal.aborted) toast.info(t('stopped'))
          else toast.warning(t('filePartial'))
          close()
          return
        }
        setWritingFile(false)
        setPage(customized ? 'custom' : 'choose')
      }
      if (!writing && received.trim()) {
        if (draft?.text.trim()) setPartial({ request, text: received })
        else setDraft({ request, text: received })
      }
      if (code === 'WORKSPACE_CHANGED') setInvalidated(true)
      if (code === 'RECORDS_CHANGED') setNotice(t('recordsChanged'))
      else if (code === 'UNSAVED_RECORD') setNotice(t('unsavedRecord'))
      else if (!job.signal.aborted && (error instanceof OrganizeInputLimit || parseContextOverflowError(error).detected)) {
        if (writing) setNotice(t(error instanceof OrganizeInputLimit ? 'inputLimitHelp' : 'providerLimitHelp'))
        else setLengthIssue({ request, prompt: error instanceof OrganizeInputLimit })
      } else if (code === 'NO_MODEL') setNotice(all('record.chat.input.placeholder.noPrimaryModel'))
      else {
        if (run.batches?.started && !(error instanceof OrganizeOutputLimit)) setPaused(run)
        const message = job.signal.aborted ? t('stopped') : received.trim() ? t('incomplete')
          : error instanceof OrganizeOutputLimit ? t('outputLimit') : t('generationFailed')
        setNotice(draft?.text.trim() ? `${message} ${t('previousDraft')}` : message)
      }
    } finally {
      controller.current = null
      setProgress(undefined)
      setBusy(undefined)
    }
  }

  function saved(change: Change, description?: string) {
    if (practice && workspace.current()) useDesktopOnboardingStore.getState().completeOrganize(practice.id, change.path)
    close()
    if (!workspace.current()) return
    toast.success(all('record.mark.toolbar.organizeSuccess', { title: change.path }), {
      description: change.refreshFailed ? t('refreshFailed') : description,
      duration: 12000,
      action: {
        label: t('undo'),
        onClick: () => {
          void undoSave(change).then(() => {
            if (practice) useDesktopOnboardingStore.getState().updateNotePath(workspace.identity, change.path, null)
            toast.success(t('undone'))
          }).catch(() => toast.error(t('undoFailed')))
        },
      },
    })
  }

  async function save() {
    if (!draft?.text.trim() || !target || busy || saving.current || invalidated) return
    saving.current = true
    setBusy('saving')
    setNotice('')
    try {
      const change = pending ? await confirmInsertion(pending)
        : await saveDraft(draft, target, workspace, t('sources', { count: draft.request.records.length }))
      if (change.pending) {
        setPending(change)
        setNotice(t('pendingSave'))
        return
      }
      saved(change)
      if (target.mode === 'new' && mobile && useArticleStore.getState().activeFilePath === change.path) router.replace('/mobile/writing')
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (code === 'WORKSPACE_CHANGED') setInvalidated(true)
      setNotice(code === 'TARGET_CHANGED' && mode !== 'new' ? t('targetChanged') : t('saveFailed'))
    } finally {
      saving.current = false
      setBusy(undefined)
    }
  }

  function dismiss() {
    if (generating) controller.current?.abort()
    else if (!busy && (draft?.text || partial?.text)) setDiscard(true)
    else if (!busy) close()
  }

  const output = <OutputFields mode={mode} folder={folder} options={options} anchor={anchor} practice={Boolean(practice)}
    pickerFailed={pickerFailed} retryPicker={() => setPickerFailed(false)}
    append={append?.path} onMode={value => { setMode(value); setNotice('') }} onFolder={setFolder} onAppend={chooseAppend} />
  const toggleOptions = [
    { label: t('includeImages'), value: includeImages, set: setIncludeImages },
    { label: t('includeReferences'), value: references, set: setReferences },
    { label: t('filterThinkingContent'), value: removeThinking, set: setRemoveThinking },
  ]
  const tagPicker = <OrganizeTagPicker options={tagOptions} total={tagTotal} selected={selectedTags}
    onChange={changeTags} disabled={Boolean(busy) || invalidated} />
  const needsSelection = choosing && scope.global && visible.length > skipped && !selected.length
  const status = invalidated ? t('workspaceChanged') : notice || (!preview && !needsSelection && reason)
  const overflow = preview && !invalidated ? lengthIssue : undefined
  const previewRecords = generating ? selected : overflow?.request.records ?? draft?.request.records ?? selected
  const progressText = !progress ? t('generating') : progress === 'final' ? t('finalizing')
    : t(progress.round === 1 ? 'batchProgress' : 'mergeProgress', {
      current: progress.current, total: progress.total, round: progress.round - 1,
    })
  useEffect(() => {
    if (writingFile && generating && useArticleStore.getState().aiGeneratingFilePath) {
      useArticleStore.setState({ aiGenerationStatus: progressText })
    }
  }, [writingFile, generating, progressText])

  if (writingFile) return null

  const body = (
    <>
        <fieldset disabled={Boolean(busy) && !(preview && generating)} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          {page !== 'custom' ? (
            <div className={cn('flex flex-col gap-3 px-5 py-4', preview && 'h-full min-h-0')}>
              {choosing && !practice && <div className="flex min-w-0 items-center gap-3">
                <span className="shrink-0 text-sm">{all('record.mark.toolbar.filter.tag')}</span>
                <div className="min-w-0 flex-1">{tagPicker}</div>
              </div>}
              {choosing && scope.global ? (
                <div className="space-y-2">
                  <p aria-live="polite" className="text-sm">{needsSelection ? t('pickFirst') : t('inputCount', { count: selected.length })}</p>
                  <RecordChoices records={visible} invalid={invalid} checked={checked} change={changeChecked} />
                </div>
              ) : (
                <details className="group/sources max-h-[35dvh] shrink-0 space-y-2 overflow-y-auto">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
                    <FileText className="size-3.5" />
                    <span aria-live="polite">{t(choosing ? 'inputCount' : 'sources', { count: previewRecords.length })}</span>
                    {!customized && skipped > 0 && <span>· {t('skippedCount', { count: skipped })}</span>}
                    <ChevronDown className="size-3.5 group-open/sources:rotate-180" />
                  </summary>
                  {!customized && skipped > 0 && <p className="text-xs text-muted-foreground">{t('skipped', { count: skipped })}</p>}
                  <RecordChoices records={previewRecords} />
                </details>
              )}
              {choosing && template && <p className="truncate text-xs text-muted-foreground" title={template.title}>
                {t('stepTemplate')} · {template.title}
              </p>}
              {!customized && hidden > 0 && <p className="text-xs text-muted-foreground">{t('hidden', { count: hidden })}</p>}
              {progress && <p className="text-xs text-muted-foreground">{t('batchHelp')}</p>}
              {overflow && (
                <Alert role="status" className="gap-y-1 border-0 bg-muted/60 p-3">
                  <Info />
                  <AlertTitle>{t(overflow.prompt ? 'tooLong' : 'providerTooLong')}</AlertTitle>
                  <AlertDescription className="text-xs leading-relaxed">
                    {t(overflow.prompt ? 'inputLimitHelp' : 'providerLimitHelp')}
                  </AlertDescription>
                </Alert>
              )}
              {preview && !overflow && <div className="relative min-h-32 flex-1">
                <OrganizeDraftEditor key={revision} markdown={generating ? stream : draft?.text ?? ''}
                  mobile={mobile} source={source} editable={Boolean(draft && !busy && !pending && !invalidated && !discard)}
                  generating={generating} onParseFailure={fallbackToSource}
                  onChange={text => setDraft(current => current && { ...current, text })} />
                {(generating ? !stream : !draft) && (
                  <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
                    {generating ? progressText : t('emptyDraft')}
                  </p>
                )}
              </div>}
              {partial && !overflow && !generating && !pending && <Button variant="outline" size="sm" onClick={() => {
                setNotice('')
                setRevision(value => value + 1)
                setPartial(draft)
                setDraft(partial)
              }}>{t('switchDraft')}</Button>}
              {!overflow && !generating && !pending && draft && (
                <details className="group/output max-h-[34dvh] shrink-0 space-y-2 overflow-y-auto"
                  onToggle={event => { if (event.currentTarget.open) setShowOutput(true) }}>
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="truncate">{mode === 'new' ? t('newNote') : t(mode)} · {mode === 'new'
                      ? folder || t('saveFolderRoot') : mode === 'append' ? append?.path : anchor?.path}</span>
                    <ChevronDown className="size-3.5 group-open/output:rotate-180" />
                  </summary>
                  {showOutput && output}
                </details>
              )}
            </div>
          ) : (
            <div className="space-y-5 p-5">
              <section className="space-y-2">
                <Label>{t('selectedRecordCount', { selected: selected.length, total: visible.length })}</Label>
                {hidden > 0 && <p className="text-xs text-muted-foreground">{t('hidden', { count: hidden })}</p>}
                {skipped > 0 && <p className="text-xs text-muted-foreground">{t('skipped', { count: skipped })}</p>}
                {scope.global && <p className="text-xs text-muted-foreground">{t('pickFirst')}</p>}
                {!practice && <>
                  <div className="grid grid-cols-2 gap-2">
                    <Choice label={t('recordRange')} value={range} items={getTemplateRangeOptions(all)}
                      onChange={value => setRange(value as GenTemplateRange)} />
                    {tagPicker}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {MARK_TYPE_OPTIONS.filter(type => records.some(record => record.type === type)).map(type => (
                      <Button key={type} size="xs" variant={types.includes(type) ? 'secondary' : 'outline'}
                        aria-pressed={types.includes(type)}
                        onClick={() => setTypes(types.includes(type) ? types.filter(item => item !== type) : [...types, type])}>
                        {all(`record.mark.type.${type}`)}
                      </Button>
                    ))}
                  </div>
                </>}
                <RecordChoices records={visible} invalid={invalid} checked={checked} change={changeChecked} />
              </section>
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>{t('stepTemplate')}</Label>
                  {!practice && !draft && <Button size="xs" variant="ghost" onClick={() => {
                    close()
                    if (mobile) router.replace('/mobile/setting/pages/template')
                    else useSettingsDialogStore.getState().openSettings('template')
                  }}>{t('manageTemplate')}</Button>}
                </div>
                <Choice label={t('selectTemplate')} value={template?.id ?? NO_TEMPLATE}
                  items={[{ value: NO_TEMPLATE, label: t('noTemplate') }, ...available.map(item => ({ label: item.title, value: item.id }))]}
                  onChange={id => chooseTemplate(available.find(item => item.id === id))} />
                {!practice && template && template.range !== GenTemplateRange.All && range !== template.range &&
                  <Button variant="link" size="xs" onClick={() => setRange(template.range)}>
                    {t('applyRange', { range: getTemplateRangeLabel(template.range, all) })}
                  </Button>}
                <Textarea value={content} onChange={event => setContent(event.target.value)}
                  aria-label={t('templateContent')} placeholder={t('templateContent')} rows={4} maxRows={10} />
                {!practice && <div className="flex gap-2">
                  <Input value={templateName} placeholder={t('templateName')} onChange={event => setTemplateName(event.target.value)} />
                  <Button variant="outline" disabled={!content.trim() || !templateName.trim()} onClick={saveTemplate}>{t('saveTemplate')}</Button>
                </div>}
              </section>
              <section className="space-y-2">
                <Label htmlFor="organize-instructions">{t('additionalRequirement')}</Label>
                <Textarea id="organize-instructions" value={instructions} onChange={event => setInstructions(event.target.value)}
                  placeholder={t('additionalRequirementPlaceholder')} maxRows={8} />
                <Label htmlFor="organize-title">{t('articleTitle')}</Label>
                <Input id="organize-title" value={title} onChange={event => setTitle(event.target.value)} placeholder={t('articleTitlePlaceholder')} />
              </section>
              <div className="flex flex-wrap gap-3">
                {toggleOptions.map(option => <Label key={option.label} className="flex items-center gap-2 text-xs">
                  <Checkbox checked={option.value} onCheckedChange={value => option.set(value === true)} />{option.label}
                </Label>)}
              </div>
              {output}
            </div>
          )}
        </fieldset>
        {status && <p role="status" className={cn('shrink-0 px-5 pb-3 text-xs',
          status === t('templateSaved') || status === t('stopped') || status === t('joinedBatches') ? 'text-muted-foreground' : 'text-destructive')}>{status}</p>}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
          {discard ? <>
            <span className="mr-auto text-xs">{t('discardPrompt')}</span>
            <Button variant="outline" onClick={() => setDiscard(false)}>{t('cancel')}</Button>
            <Button variant="destructive" onClick={close}>{t('discard')}</Button>
          </> : generating ? <>
            <span role="status" className="mr-auto flex items-center gap-2 text-xs tabular-nums"><Spinner />{progressText}</span>
            <Button variant="outline" onClick={() => controller.current?.abort()}><Square />{t('stop')}</Button>
          </> : busy ? <Spinner /> : choosing ? <>
            <Button variant="outline" disabled={invalidated} onClick={customize}><Settings2 />{t('custom')}</Button>
            <Button disabled={generatingDisabled} onClick={() => generate()}><Sparkles />{t('quickOrganize')}</Button>
          </> : overflow ? <>
            {draft && <Button variant="ghost" className="mr-auto" onClick={() => setLengthIssue(undefined)}>{t('backToDraft')}</Button>}
            <Button onClick={customize}><Settings2 />{t('adjustInput')}</Button>
          </> : preview ? <>
            {pending ? <Button disabled={invalidated} onClick={save}>{t('retrySave')}</Button> : <>
              <Button variant="ghost" className="mr-auto" onClick={() => {
                setNotice('')
                customize()
              }}>{customized ? <><ArrowLeft />{t('revise')}</> : <><Settings2 />{t('custom')}</>}</Button>
              <Button variant="outline" disabled={generatingDisabled} onClick={() => generate(paused?.request ?? draft?.request)}>
                <RotateCcw />{t(paused ? 'resumeBatches' : 'retry')}
              </Button>
              {draft && <Button disabled={!target || !draft.text.trim() || invalidated} onClick={save}><Save />{t('save')}</Button>}
            </>}
          </> : <>
            {draft && <Button variant="ghost" className="mr-auto" onClick={() => {
              setLengthIssue(undefined)
              setPage('preview')
            }}>{t('backToDraft')}</Button>}
            <Button disabled={generatingDisabled} onClick={() => generate()}>
              {t('generateCount', { count: selected.length })}
            </Button>
          </>}
        </div>
    </>
  )

  if (preview) {
    const host = mobile ? null : document.getElementById('organize-editor-host')
    return createPortal(
      <section ref={editorPane} tabIndex={-1} aria-label={t('draft')} data-allow-text-selection
        className={cn('flex h-full min-h-0 min-w-0 flex-col bg-background text-sm outline-none',
          !host && 'fixed inset-0 z-50', mobile && 'mobile-app-shell pb-[env(safe-area-inset-bottom)]')}
        onKeyDown={event => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            if (discard) setDiscard(false)
            else dismiss()
          } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            if (!discard && !invalidated && !overflow) void save()
          }
        }}>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <Sparkles className="size-4 shrink-0" />
          <h2 className="min-w-0 flex-1 truncate font-medium">{generating
            ? all('record.mark.toolbar.organizeNotes') : t('draft')}</h2>
          {!generating && draft && !overflow && <Button variant="ghost" size="sm" disabled={Boolean(busy)}
            onClick={() => setSource(value => !value)}>
            {all(source ? 'settings.editor.sourceMode.visual' : 'settings.editor.sourceMode.source')}
          </Button>}
          {!generating && <Button aria-label={all('common.close')} size="icon" variant="ghost" disabled={Boolean(busy)}
            onClick={dismiss}><X /></Button>}
        </header>
        {body}
      </section>, host ?? document.body,
    )
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
      <DialogContent
        onInteractOutside={event => { if (busy || draft) event.preventDefault() }}
        className={cn('flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0', !choosing && 'sm:max-w-3xl',
          mobile && 'max-h-[94dvh] w-[calc(100vw-1rem)]')}>
        <DialogHeader className="shrink-0 border-b px-5 py-4 pr-10">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Sparkles className="size-4" />
            {choosing ? all('record.mark.toolbar.organizeNotes') : t('custom')}
          </DialogTitle>
          {scopeText && <p className="truncate text-xs text-muted-foreground" title={scopeText}>{scopeText}</p>}
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  )
}
