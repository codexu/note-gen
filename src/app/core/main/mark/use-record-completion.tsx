'use client'

import { isUntaggedTag } from '@/lib/record-tags'
import { EmitterRecordEvents } from '@/config/emitters'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { getDefaultRecordSaveTagId } from '@/lib/record-save-target'
import { getMarkById } from '@/db/marks'
import { toast } from '@/hooks/use-toast'
import emitter from '@/lib/emitter'
import { handleRecordComplete } from '@/lib/record-navigation'
import { createRecordTab } from '@/app/core/main/mark/mark-record-tab'
import useArticleStore from '@/stores/article'
import useMarkStore from '@/stores/mark'
import useSettingStore from '@/stores/setting'
import { useSidebarStore } from '@/stores/sidebar'
import useTagStore from '@/stores/tag'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useCallback } from 'react'

interface CompleteRecordOptions {
  markId?: number | null
  tagId?: number | null
  typeLabel?: string
  background?: boolean
  summarizeImport?: boolean
  revealInRecordSidebar?: boolean
}

export function useRecordCompletion() {
  const router = useRouter()
  const pathname = usePathname()
  const t = useTranslations()
  const { fetchMarks, fetchMarkPreviews, setPendingScrollMarkId, setHighlightedMarkId } = useMarkStore()
  const { fetchTags, getCurrentTag, setCurrentTagId } = useTagStore()

  const refreshRecords = useCallback(async (tagId?: number | null, selectTarget = false) => {
    if (selectTarget && tagId) {
      await setCurrentTagId(tagId)
    }

    await fetchTags()
    getCurrentTag()
    if (pathname.startsWith('/mobile')) {
      const state = useMarkStore.getState()
      if (state.trashState && !selectTarget) await state.fetchTrashMarkPreviews()
      else {
        if (state.trashState) await state.setTrashState(false, { deferFetch: true })
        await fetchMarkPreviews(true)
      }
    } else {
      await fetchMarks()
    }
    emitter.emit(EmitterRecordEvents.refreshMarks)
  }, [fetchMarkPreviews, fetchMarks, fetchTags, getCurrentTag, pathname, setCurrentTagId])

  // Refreshing can finish after a navigation, or while editing a different
  // record in the tablet's detail pane. Never replace that screen.
  const canNavigate = useCallback(() => !pathname.startsWith('/mobile') || (
    window.location.pathname === pathname && !pathname.startsWith('/mobile/record/detail')
  ), [pathname])

  const highlightSavedRecord = useCallback(async (markId?: number | null, tagId?: number | null) => {
    await refreshRecords(tagId, true)
    if (!canNavigate()) return
    handleRecordComplete(router)

    if (markId) {
      setPendingScrollMarkId(markId)
      setHighlightedMarkId(markId)
    }
  }, [canNavigate, refreshRecords, router, setHighlightedMarkId, setPendingScrollMarkId])

  const openRecordDetail = useCallback(async (markId: number, tagId?: number | null) => {
    await refreshRecords(tagId, true)

    if (pathname.startsWith('/mobile')) {
      if (canNavigate()) router.replace(`/mobile/record/detail?id=${markId}`)
      return
    }

    handleRecordComplete(router)
    const mark = await getMarkById(markId)
    if (!mark) {
      return
    }

    const articleState = useArticleStore.getState()
    const recordTab = createRecordTab(mark, t(`record.mark.type.${mark.type}`))
    const existingTab = articleState.openTabs.find((tab) => tab.path === recordTab.path)

    useMarkStore.getState().setActiveMarkId(markId)
    if (existingTab) {
      await articleState.setActiveTabId(existingTab.id)
    } else {
      await articleState.addTab(recordTab)
    }
    await articleState.setActiveFilePath('')
    await useSidebarStore.getState().showCenterPanel()
  }, [canNavigate, pathname, refreshRecords, router, t])

  const finish = useCallback(async ({ markId, tagId, typeLabel, background = false, revealInRecordSidebar = false, summarizeImport }: CompleteRecordOptions = {}) => {
    if (tagId) {
      await useSettingStore.getState().setLastRecordTagId(tagId)
    }

    // Captures made over other apps only refresh data. Opening a record or
    // changing editor tabs here can activate the main window through its effects.
    if (background) {
      await refreshRecords()
      return
    }

    const mobile = pathname.startsWith('/mobile')
    // Don't navigate away from a new screen while an earlier import finishes.
    const completionBehavior = !canNavigate() ? 'stay' : revealInRecordSidebar ? 'highlight' : useSettingStore.getState().recordCompletionBehavior
    if (completionBehavior === 'stay') {
      await refreshRecords()
    } else if (completionBehavior === 'open' && markId) {
      await openRecordDetail(markId, tagId)
    } else {
      await highlightSavedRecord(markId, tagId)
    }
    
    const destination = useTagStore.getState().tags.find(tag => tag.id === tagId)
    const tagName = destination && !isUntaggedTag(destination) ? destination.name : undefined
    const savedDescription = typeLabel
      ? t('record.capture.savedWithType', { type: typeLabel })
      : undefined

    if (mobile) mobileHaptic('success')
    if (summarizeImport) return
    toast({
      mobile: mobile && completionBehavior === 'stay',
      title: t('record.capture.saved'),
      description: tagName
        ? `${savedDescription || t('record.capture.saved')} · ${t('record.capture.saveTarget')}: ${tagName}`
        : savedDescription,
      action: markId && canNavigate() ? {
        label: t('record.capture.viewRecord'),
        onClick: () => {
          void openRecordDetail(markId, tagId)
        },
      } : undefined,
    })
  }, [canNavigate, highlightSavedRecord, openRecordDetail, pathname, refreshRecords, t])

  return useCallback(async (options?: CompleteRecordOptions) => {
    try {
      await finish(options)
    } catch (error) {
      if (!pathname.startsWith('/mobile')) throw error
      // The insert has committed. Retrying the capture would duplicate it.
      console.error('Could not refresh saved records', error)
      toast({ title: t('record.capture.savedRefreshFailed'), variant: 'destructive' })
    }
  }, [finish, pathname, t])
}

// A system picker returns a single selection. Process it serially to limit
// peak memory, keep one destination and navigate only once per selection.
export function useMobileRecordImport() {
  const complete = useRecordCompletion()
  const t = useTranslations()
  return async function importSelection<T>(
    items: T[],
    type: 'image' | 'file',
    save: (item: T, tagId: number, progress: (label: string) => void) => Promise<{ id: number; notice?: string }>,
    skipped = 0,
  ) {
    if (!items.length && !skipped) return
    const { addQueue, removeQueue, setQueue } = useMarkStore.getState()
    const queueId = crypto.randomUUID()
    const total = items.length + skipped
    let saved = 0
    let lastId: number | undefined
    let notice: string | undefined
    try {
      const tagId = await getDefaultRecordSaveTagId()
      addQueue({ queueId, tagId, type, progress: t('common.loading'), startTime: Date.now() })
      for (const [index, item] of items.entries()) {
        const progress = (label: string) => setQueue(queueId, {
          progress: items.length > 1 ? `${index + 1}/${items.length} · ${label}` : label,
        })
        try {
          const result = await save(item, tagId, progress)
          if (!result.id) throw new Error(t('record.mark.detail.saveFailed'))
          lastId = result.id
          notice ??= result.notice
          saved++
        } catch (error) {
          console.error('Record import failed', error)
          if (total === 1) throw error
        }
      }
      const summarizeImport = total > 1 || !!notice
      if (lastId) await complete({ markId: lastId, tagId, typeLabel: t(`record.mark.type.${type}`), summarizeImport })
      if (summarizeImport) {
        toast({
          mobile: true,
          title: t('record.capture.importResult', { saved, total }),
          description: notice,
          variant: saved < total ? 'destructive' : 'default',
        })
      }
    } catch (error) {
      toast({ title: t('common.error'), description: String(error), variant: 'destructive' })
    } finally {
      removeQueue(queueId)
    }
  }
}
