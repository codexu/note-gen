'use client'

import { useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { deleteMarks, delMark, trashMarksWithUndo } from '@/db/marks'
import { isMobileDevice } from '@/lib/check'
import { toast, UNDO_TOAST_DURATION } from '@/hooks/use-toast'
import useMarkStore from '@/stores/mark'
import useTagStore from '@/stores/tag'

export function useTrashRecords() {
  const t = useTranslations()
  return useCallback(async (ids: number[]) => {
    if (!ids.length) return false
    try {
      if (isMobileDevice()) {
        if (ids.length === 1) await delMark(ids[0])
        else await deleteMarks(ids)
        return true
      }
      const undo = await trashMarksWithUndo(ids)
      toast({
        title: t('record.trash.movedToTrash', { count: ids.length }),
        duration: UNDO_TOAST_DURATION,
        action: {
          label: t('desktopMenu.undo'),
          onClick: async () => {
            try {
              await undo()
            } catch {
              toast({ title: t('record.trash.undoFailed'), variant: 'destructive' })
            }
            const state = useMarkStore.getState()
            await Promise.all([
              state.trashState ? state.fetchAllTrashMarks() : state.fetchMarks(),
              state.fetchAllMarks(),
              useTagStore.getState().fetchTags(),
            ]).catch(() => toast({ title: t('common.error'), variant: 'destructive' }))
          },
        },
      })
      return true
    } catch {
      toast({ title: t('record.trash.moveFailed'), variant: 'destructive' })
      return false
    }
  }, [t])
}
