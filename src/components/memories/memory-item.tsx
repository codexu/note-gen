'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Brain, Check, Ellipsis, Pencil, Pin, PinOff, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { CollectionRow, CollectionSheet } from '@/app/core/setting/components/setting-collection'
import { ResponsiveActionMenu } from '@/components/responsive-action-menu'
import { MemoryForm } from './memory-form'
import useMemoriesStore from '@/stores/memories'
import useSettingStore from '@/stores/setting'
import type { Memory } from '@/db/memories'

interface MemoryItemProps {
  memory: Memory
}

export function MemoryItem({ memory }: MemoryItemProps) {
  const t = useTranslations('settings.memories')
  const [editing, setEditing] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const { approveMemory, archiveMemory, restoreMemory, permanentlyDeleteMemory, updateMemory } =
    useMemoriesStore()
  const { systemPrompt, setSystemPrompt } = useSettingStore()
  const guidanceLine = `- ${memory.content.trim()}`
  const isPromoted = systemPrompt.split('\n').some((line) => line.trim() === guidanceLine)
  const archive = async () => {
    await archiveMemory(memory.id)
    toast(t('archived'), {
      action: {
        label: t('actions.undo'),
        onClick: () => void restoreMemory(memory.id),
      },
    })
  }

  const promoteToGuidance = async () => {
    if (isPromoted) return
    const next = [systemPrompt.trim(), guidanceLine].filter(Boolean).join('\n')
    await setSystemPrompt(next)
    await updateMemory(memory.id, { applyMode: 'always' })
    toast.success(t('promoted'))
  }

  const removeFromGuidance = async () => {
    const next = systemPrompt
      .split('\n')
      .filter((line) => line.trim() !== guidanceLine)
      .join('\n')
      .trim()
    await setSystemPrompt(next)
    await updateMemory(memory.id, { applyMode: 'relevant' })
    toast.success(t('demoted'))
  }

  return (
    <>
      <CollectionRow
        icon={<Brain />}
        multiline
        title={memory.content}
        onOpen={() => setEditing(true)}
        description={
          <>
            {memory.lastRecallReason
              ? t('lastRecallReason', { reason: memory.lastRecallReason })
              : t('neverRecalled')}
            {' · '}
            {t('accessCount', { count: memory.accessCount })}
          </>
        }
        badges={
          <>
            <Badge variant="secondary">{t(`kinds.${memory.kind}`)}</Badge>
            <Badge variant="outline">{t(`scopes.${memory.scopeType}`)}</Badge>
            {memory.applyMode === 'always' && (
              <Badge variant="secondary">
                <Pin />
                {t('always')}
              </Badge>
            )}
            {memory.sensitivity === 'suspected_sensitive' && (
              <Badge variant="destructive">
                <ShieldAlert />
                {t('sensitive.badge')}
              </Badge>
            )}
            {memory.indexingStatus !== 'ready' && (
              <Badge variant="outline">{t(`indexing.${memory.indexingStatus}`)}</Badge>
            )}
          </>
        }
        actions={
          <>
            {memory.status === 'pending' && (
              <Button variant="outline" size="sm" onClick={() => void approveMemory(memory.id)}>
                <Check data-icon="inline-start" />
                {t('actions.approve')}
              </Button>
            )}
            <ResponsiveActionMenu
              title={t('actions.more')}
              trigger={
                <Button variant="ghost" size="icon-sm" aria-label={t('actions.more')}>
                  <Ellipsis />
                </Button>
              }
              desktopClassName="w-max min-w-48 whitespace-nowrap"
              items={[
                { key: 'edit', label: t('actions.edit'), icon: <Pencil />, onSelect: () => setEditing(true) },
                isPromoted
                  ? {
                      key: 'demote',
                      label: t('actions.demote'),
                      icon: <PinOff />,
                      onSelect: removeFromGuidance,
                    }
                  : {
                      key: 'promote',
                      label: t('actions.promote'),
                      icon: <Pin />,
                      onSelect: promoteToGuidance,
                    },
                memory.status === 'archived'
                  ? {
                      key: 'restore',
                      label: t('actions.restore'),
                      icon: <RotateCcw />,
                      onSelect: () => restoreMemory(memory.id),
                    }
                  : { key: 'archive', label: t('actions.archive'), icon: <Trash2 />, onSelect: archive },
                ...(memory.status === 'archived'
                  ? [
                      {
                        key: 'delete',
                        label: t('actions.deletePermanently'),
                        icon: <Trash2 />,
                        destructive: true,
                        separatorBefore: true,
                        onSelect: () => setDeleteOpen(true),
                      },
                    ]
                  : []),
              ]}
            />
          </>
        }
      />
      <CollectionSheet
        open={editing}
        onClose={() => setEditing(false)}
        title={t('editTitle')}
        description={t('editDescription')}
      >
        <MemoryForm memory={memory} onSuccess={() => setEditing(false)} />
      </CollectionSheet>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteConfirm.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteConfirm.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('deleteConfirm.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void permanentlyDeleteMemory(memory.id)}>
              {t('actions.deletePermanently')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
