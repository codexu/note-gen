'use client'

import { UNDO_TOAST_DURATION } from '@/hooks/use-toast'
import { useRef, useState } from 'react'
import { Archive, ArchiveRestore, Ellipsis, Loader2, Pencil, Pin, PinOff, Trash2, Undo2, WandSparkles } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { ResponsiveActionMenu } from '@/components/responsive-action-menu'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { getConversationTextPage } from '@/db/chats'
import type { Conversation } from '@/db/conversations'
import { agentSessionManager, isActiveTask } from '@/lib/agent/agent-session-manager'
import { generateConversationTitle } from '@/lib/ai/conversation-title'
import { getAISettingsByModelId } from '@/lib/ai/utils'
import useChatStore from '@/stores/chat'
import useChatScheduleStore from '@/stores/chat-schedule'
import useSettingStore from '@/stores/setting'

export function LeaveTemporaryConversationDialog({ onClose, onConfirm }: {
  onClose: () => void
  onConfirm: () => void
}) {
  const t = useTranslations()
  return (
    <AlertDialog open onOpenChange={open => { if (!open) onClose() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('record.chat.history.leaveTemporary')}</AlertDialogTitle>
          <AlertDialogDescription>{t('record.chat.empty.temporary.description')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{t('record.chat.history.switch')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function useRestoreConversation(conversation: Conversation) {
  const t = useTranslations('record.chat.history')
  return async (undo = false) => {
    await useChatStore.getState().setConversationArchived(conversation.id, false)
    if (useChatScheduleStore.getState().plans.has(conversation.syncId)) toast.success(t('restoredSchedule'))
    else if (!undo) toast.success(t('restored'))
  }
}

export function UndoArchiveButton({ conversation }: { conversation: Conversation }) {
  const t = useTranslations('record.chat.history')
  const [busy, setBusy] = useState(false)
  const restoreConversation = useRestoreConversation(conversation)

  async function restore() {
    if (busy) return
    setBusy(true)
    try {
      await restoreConversation(true)
    } catch {
      toast.error(t('actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="shrink-0 pointer-coarse:h-11"
      aria-label={t('restoreNamed', { title: conversation.title })}
      disabled={busy}
      onClick={() => void restore()}
    >
      {busy ? <Loader2 className="motion-safe:animate-spin" /> : <Undo2 />}
      {t('undo')}
    </Button>
  )
}

export function ConversationActions({ conversation, disabled, onArchived }: {
  conversation: Conversation
  disabled?: boolean
  onArchived?: (id: number) => void
}) {
  const t = useTranslations()
  const restoreConversation = useRestoreConversation(conversation)
  const [dialog, setDialog] = useState<'rename' | 'delete'>()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [suggesting, setSuggesting] = useState(false)
  const suggestionId = useRef(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const { id, isPinned } = conversation

  async function run(operation: () => Promise<unknown>) {
    if (disabled || pending.current) return
    pending.current = true
    setBusy(true)
    try {
      await operation()
      setDialog(undefined)
    } catch (error) {
      if (dialog === 'delete' && error instanceof Error && error.message === 'CONVERSATION_BUSY') {
        setDialog(undefined)
        toast.error(t('record.chat.history.deleteBusy'))
      } else {
        toast.error(t(dialog === 'delete' ? 'record.chat.history.deleteFailed' : 'record.chat.history.actionFailed'))
      }
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function invalidateSuggestion() {
    suggestionId.current++
    setSuggesting(false)
  }

  async function suggestTitle() {
    const requestId = ++suggestionId.current
    const current = () => !!trigger.current && requestId === suggestionId.current
    setSuggesting(true)
    try {
      const model = useSettingStore.getState().primaryModel
      const [config, [first]] = await Promise.all([getAISettingsByModelId(model), getConversationTextPage(id, '', 0, 1)])
      if (!current()) return
      const suggestion = config && first && await generateConversationTitle(first.content, config)
      if (!current()) return
      if (suggestion) setTitle(suggestion)
      else toast.error(t('record.chat.history.suggestFailed'))
    } catch {
      if (current()) toast.error(t('record.chat.history.suggestFailed'))
    } finally {
      if (current()) setSuggesting(false)
    }
  }

  function closeDialog() {
    if (pending.current) return
    invalidateSuggestion()
    setDialog(undefined)
  }

  function restoreFocus() {
    trigger.current?.focus({ preventScroll: true })
  }

  function requestDelete() {
    if (isActiveTask(agentSessionManager.getTasks().get(id)) || useChatScheduleStore.getState().plans.get(conversation.syncId)?.running) {
      toast.error(t('record.chat.history.deleteBusy'))
      return
    }
    setDialog('delete')
  }

  return (
    <>
      <ResponsiveActionMenu
        title={conversation.title}
        desktopClassName={conversation.archivedAt ? 'w-48' : 'w-40'}
        trigger={
          <Button
            ref={trigger}
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={busy || disabled}
            className="shrink-0 text-muted-foreground hover:bg-background/80 aria-expanded:bg-background/80 pointer-coarse:size-11"
            aria-label={t('record.chat.history.actions', { title: conversation.title })}
          >
            <Ellipsis />
          </Button>
        }
        items={conversation.archivedAt ? [
          {
            key: 'restore',
            icon: <ArchiveRestore />,
            label: t('record.chat.history.restore'),
            onSelect: () => run(() => restoreConversation()),
          },
          {
            key: 'delete',
            icon: <Trash2 />,
            label: t('record.chat.history.deletePermanently'),
            destructive: true,
            separatorBefore: true,
            onSelect: requestDelete,
          },
        ] : [
          {
            key: 'pin',
            icon: isPinned ? <PinOff /> : <Pin />,
            label: t(isPinned ? 'common.unpin' : 'common.pin'),
            onSelect: () => run(() => useChatStore.getState().toggleConversationPin(id)),
          },
          {
            key: 'rename',
            icon: <Pencil />,
            label: t('record.chat.history.rename'),
            onSelect: () => {
              setTitle(conversation.title)
              setDialog('rename')
            },
          },
          {
            key: 'archive',
            icon: <Archive />,
            label: t('record.chat.history.archive'),
            separatorBefore: true,
            onSelect: () => run(async () => {
              await useChatStore.getState().setConversationArchived(id, true)
              if (onArchived) {
                onArchived(id)
                return
              }
              const scheduled = useChatScheduleStore.getState().plans.has(conversation.syncId)
              toast.success(scheduled ? t('record.chat.history.archivedSchedule', { title: conversation.title }) : t('record.chat.history.archived'), {
                duration: UNDO_TOAST_DURATION,
                action: {
                  label: t('record.chat.history.undo'),
                  onClick: () => {
                    void restoreConversation(true)
                      .catch(() => toast.error(t('record.chat.history.actionFailed')))
                  },
                },
              })
            }),
          },
        ]}
      />
      {dialog === 'delete' && !!conversation.archivedAt && (
        <AlertDialog open onOpenChange={closeDialog}>
          <AlertDialogContent className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={restoreFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle className="wrap-anywhere">
                {t('record.chat.history.deleteTitle', { title: conversation.title })}
              </AlertDialogTitle>
              <AlertDialogDescription>{t('record.chat.history.deleteDescription')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy} className="pointer-coarse:h-11">{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                className="pointer-coarse:h-11"
                disabled={busy || disabled}
                onClick={event => {
                  event.preventDefault()
                  void run(async () => {
                    await useChatStore.getState().deleteArchivedConversation(id)
                    toast.success(t('record.chat.history.deleted'))
                  })
                }}
              >
                {busy && <Loader2 data-icon="inline-start" className="motion-safe:animate-spin" />}
                {t('record.chat.history.deletePermanently')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {dialog === 'rename' && (
        <Dialog open onOpenChange={closeDialog}>
          <DialogContent aria-describedby={undefined} onCloseAutoFocus={restoreFocus}>
            <DialogHeader>
              <DialogTitle>{t('record.chat.history.rename')}</DialogTitle>
            </DialogHeader>
            <form
              className="grid min-w-0 gap-4"
              onSubmit={event => {
                event.preventDefault()
                if (!title.trim() || suggesting) return
                if (title.trim() === conversation.title) return closeDialog()
                void run(() => useChatStore.getState().updateConversationTitle(id, title.trim()))
              }}
            >
              <InputGroup focusRing="subtle" className="h-11 md:h-9">
                <InputGroupInput
                  aria-label={t('record.chat.history.rename')}
                  value={title}
                  onChange={event => { invalidateSuggestion(); setTitle(event.target.value) }}
                  onFocus={event => event.currentTarget.select()}
                  disabled={busy}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    type="button"
                    disabled={busy || suggesting}
                    title={t('record.chat.history.suggestHint')}
                    onClick={() => void suggestTitle()}
                  >
                    {suggesting ? <Loader2 className="motion-safe:animate-spin" /> : <WandSparkles />}
                    {t('record.chat.history.suggest')}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={closeDialog}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={busy || suggesting || !title.trim()}>{t('common.save')}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
