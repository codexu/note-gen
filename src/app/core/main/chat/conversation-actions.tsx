'use client'

import { useRef, useState } from 'react'
import { Archive, ArchiveRestore, Ellipsis, Loader2, Pencil, Pin, PinOff, Undo2, WandSparkles } from 'lucide-react'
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
import { generateConversationTitle } from '@/lib/ai/conversation-title'
import { getAISettingsByModelId } from '@/lib/ai/utils'
import useChatStore from '@/stores/chat'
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

export function RestoreConversationButton({ conversation, undo = false }: {
  conversation: Conversation
  undo?: boolean
}) {
  const t = useTranslations('record.chat.history')
  const [busy, setBusy] = useState(false)

  async function restore() {
    if (busy) return
    setBusy(true)
    try {
      await useChatStore.getState().setConversationArchived(conversation.id, false)
      if (!undo) toast.success(t('restored'))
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
      variant={undo ? 'ghost' : 'outline'}
      className="shrink-0 pointer-coarse:h-11"
      aria-label={t('restoreNamed', { title: conversation.title })}
      disabled={busy}
      onClick={() => void restore()}
    >
      {busy ? <Loader2 className="motion-safe:animate-spin" /> : undo ? <Undo2 /> : <ArchiveRestore />}
      {t(undo ? 'undo' : 'restore')}
    </Button>
  )
}

export function ConversationActions({ conversation, onArchived }: {
  conversation: Conversation
  onArchived?: (id: number) => void
}) {
  const t = useTranslations()
  const [renaming, setRenaming] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const suggestionId = useRef(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const { id, isPinned } = conversation

  async function run(operation: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try {
      await operation()
      setRenaming(false)
    } catch {
      toast.error(t('record.chat.history.actionFailed'))
    } finally {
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
    if (busy) return
    invalidateSuggestion()
    setRenaming(false)
  }

  function restoreFocus() {
    trigger.current?.focus({ preventScroll: true })
  }

  return (
    <>
      <ResponsiveActionMenu
        title={conversation.title}
        desktopClassName="w-40"
        trigger={
          <Button
            ref={trigger}
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={busy}
            className="shrink-0 text-muted-foreground hover:bg-background/80 aria-expanded:bg-background/80 pointer-coarse:size-11"
            aria-label={t('record.chat.history.actions', { title: conversation.title })}
          >
            <Ellipsis />
          </Button>
        }
        items={[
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
              setRenaming(true)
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
              toast.success(t('record.chat.history.archived'), {
                action: {
                  label: t('record.chat.history.undo'),
                  onClick: () => {
                    void useChatStore.getState().setConversationArchived(id, false)
                      .catch(() => toast.error(t('record.chat.history.actionFailed')))
                  },
                },
              })
            }),
          },
        ]}
      />
      {renaming && (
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
