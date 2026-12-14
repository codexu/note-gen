'use client'

import { useEffect, useRef, useState } from 'react'
import { isSameDay, isSameYear } from 'date-fns'
import { CalendarClock, Info } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import {
  ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription,
  ResponsiveDialogHeader, ResponsiveDialogTitle,
} from '@/components/responsive-dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { FieldSet } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import type { Conversation } from '@/db/conversations'
import { getAISettingsByModelId } from '@/lib/ai/utils'
import { createScheduleFolder, previewSchedulePath, validateScheduleOutput } from '@/lib/chat-schedule/output'
import { defaultSchedule, nextOccurrence, normalizeSchedule, validateSchedule, type ScheduleDraft } from '@/lib/chat-schedule/plan'
import { cn } from '@/lib/utils'
import useChatScheduleStore from '@/stores/chat-schedule'
import useChatStore from '@/stores/chat'
import useSettingStore from '@/stores/setting'
import { ScheduleFields } from './conversation-schedule-fields'
import { ScheduleStats } from './schedule-stats'

interface EditorProps {
  conversation: Conversation
  initial: ScheduleDraft
  onClose: () => void
  proposal?: {
    remember: (draft: ScheduleDraft) => void
    approve: (draft: ScheduleDraft) => boolean
  }
}

export function ScheduleEditor({ conversation, initial, onClose, proposal }: EditorProps) {
  const t = useTranslations('record.chat.schedule')
  const common = useTranslations('common')
  const tray = useTranslations('tray')
  const locale = useLocale()
  const { syncId, title } = conversation
  const plan = useChatScheduleStore(state => state.plans.get(syncId))
  const [revision] = useState(plan?.updatedAt)
  const [workspace] = useState(() => useChatScheduleStore.getState().workspace)
  const [draft, setDraft] = useState<ScheduleDraft>(() => ({ ...defaultSchedule(), ...initial }))
  const [pending, setPending] = useState(false)
  const [missingFolder, setMissingFolder] = useState('')
  const submitting = useRef(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now)
  const nextAt = nextOccurrence(draft, now)
  const blockedByEndDate = nextAt === null && !!draft.endDate && nextOccurrence({ ...draft, endDate: undefined }, now) !== null
  const [section, setSection] = useState<string>(() => {
    if (blockedByEndDate) return 'advanced'
    if (draft.folder !== undefined && draft.templatePath) return 'output'
    return draft.readWorkspace ? 'access' : ''
  })
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(Date.now()), 60_000 - now % 60_000)
    return () => window.clearTimeout(timer)
  }, [now])
  const nextTime = nextAt && (isSameDay(nextAt, now)
    ? `${common('today')} ${new Date(nextAt).toLocaleTimeString(locale, { timeStyle: 'short' })}`
    : new Date(nextAt).toLocaleString(locale, {
      year: isSameYear(nextAt, now) ? undefined : 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }))
  const stale = revision !== plan?.updatedAt
  const problem = plan?.running ? t('busy') : stale ? t('changed') : error

  function change(patch: Partial<ScheduleDraft>) {
    if (submitting.current) return
    const next = { ...draft, ...patch }
    setError('')
    setMissingFolder('')
    setDraft(next)
    proposal?.remember(next)
  }

  function stillCurrent() {
    const store = useChatScheduleStore.getState()
    const current = useChatStore.getState().conversations.find(item => item.syncId === syncId)
    const saved = store.plans.get(syncId)
    return current && !current.archivedAt && store.workspace === workspace
      && !saved?.running && saved?.updatedAt === revision
  }

  async function save(confirmedFolder?: string) {
    if (submitting.current || plan?.running || stale || (!proposal && !plan)) return
    const value = normalizeSchedule(draft)
    if (draft.folder !== undefined && !previewSchedulePath(draft, title)) {
      setSection('output')
      return setError(t('invalidPath'))
    }
    if (!value || !validateSchedule(value)) return setError(t('invalid'))
    submitting.current = true
    setPending(true)
    setError('')
    try {
      const config = await getAISettingsByModelId(value.modelId || useSettingStore.getState().primaryModel)
      if (!config?.model || (value.requireWeb && !config.enableWebSearch)) {
        setSection('advanced')
        return setError(t(config?.model ? 'noWeb' : 'noModel'))
      }
      if (!stillCurrent()) return setError(t('changed'))
      if (confirmedFolder && confirmedFolder === value.folder) {
        await createScheduleFolder(confirmedFolder, workspace)
      }
      await validateScheduleOutput(value, workspace)
      if (!stillCurrent()) return setError(t('changed'))
      if (proposal) {
        // The live tool consumes the user's exact draft. It owns persistence
        // and reports success only after the database write has completed.
        if (!proposal.approve(value)) setError(t('changed'))
        return
      }
      await useChatScheduleStore.getState().save(syncId, value)
      toast.success(t('saved'))
      onClose()
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : ''
      if (code === 'WORKSPACE_CHANGED' || !stillCurrent()) return setError(t('changed'))
      if (code === 'MISSING_SCHEDULE_FOLDER' && value.folder && !confirmedFolder) {
        setSection('output')
        return setMissingFolder(value.folder)
      }
      const outputErrors: Record<string, string> = {
        INVALID_SCHEDULE_FOLDER: 'invalidFolder',
        INVALID_SCHEDULE_TEMPLATE: 'invalidTemplate',
        INVALID_SCHEDULE_PATH: 'invalidPath',
        SCHEDULE_FOLDER_CREATE_FAILED: 'createFolderFailed',
        MISSING_SCHEDULE_FOLDER: 'createFolderFailed',
      }
      const errorKey = outputErrors[code]
      if (errorKey) setSection('output')
      setError(errorKey && t.has(errorKey) ? t(errorKey) : t('actionFailed'))
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  const fields = (
    <FieldSet disabled={pending || stale} className={cn('@container min-h-0 min-w-0',
      !proposal && 'app-panel-scrollbar overflow-y-auto overscroll-contain px-5 py-4')}>
      <ScheduleFields draft={draft} change={change} title={title} nextAt={nextAt} section={section} setSection={setSection} />
      {!proposal && plan && <ScheduleStats conversationId={conversation.id} />}
    </FieldSet>
  )

  const footer = (
    <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
      {problem && <p role="alert" className="w-full text-xs text-destructive">{problem}</p>}
      <div className="flex min-w-0 items-center gap-1 text-xs tabular-nums text-muted-foreground">
        <span role="status">
          {nextTime ? t('next', { time: nextTime }) : t(blockedByEndDate ? 'checkEndDate' : 'noNext')}
        </span>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" className="pointer-coarse:size-9" aria-label={t('runtimeInfo')}>
              <Info />
            </Button>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" collisionPadding={8} className="max-w-[calc(100vw-1rem)] text-xs leading-5">
            {t('local')}
          </PopoverContent>
        </Popover>
      </div>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" disabled={pending} onClick={onClose}>
          {common('cancel')}
        </Button>
        <Button type="button" size="sm" className="pointer-coarse:h-11" onClick={() => void save()}
          disabled={pending || stale || plan?.running || !draft.prompt.trim() || !nextAt}>
          {pending && <Spinner data-icon="inline-start" />}{t('confirmSave')}
        </Button>
      </div>
      {missingFolder && (
        <AlertDialog open onOpenChange={open => { if (!open) setMissingFolder('') }}>
          <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
            <AlertDialogHeader>
              <AlertDialogTitle>{t.has('createFolderTitle') ? t('createFolderTitle') : tray('newFolder')}</AlertDialogTitle>
              <AlertDialogDescription className="whitespace-pre-wrap wrap-anywhere">
                {t.has('createFolderDescription')
                  ? t('createFolderDescription', { folder: missingFolder })
                  : <bdi>{missingFolder}</bdi>}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{common('cancel')}</AlertDialogCancel>
              <AlertDialogAction disabled={pending || stale || plan?.running || !nextAt}
                onClick={() => void save(missingFolder)}>
                {t.has('createFolderAndSave') ? t('createFolderAndSave') : t('confirmSave')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )

  if (proposal) {
    return (
      <Card className="w-full min-w-0 gap-3 ring-inset">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CalendarClock className="size-4 shrink-0 text-muted-foreground" />{t(plan ? 'edit' : 'create')}
          </CardTitle>
        </CardHeader>
        <CardContent>{fields}</CardContent>
        <CardFooter className="py-3">{footer}</CardFooter>
      </Card>
    )
  }
  return (
    <ResponsiveDialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
      <ResponsiveDialogContent className="flex max-h-[88dvh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <ResponsiveDialogHeader className="min-w-0 shrink-0 gap-1 border-b px-5 py-4">
          <ResponsiveDialogTitle>{t('edit')}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="truncate">{title}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        {fields}
        <div className="shrink-0 border-t bg-muted/25 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {footer}
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
