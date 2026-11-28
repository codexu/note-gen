"use client"

import { TooltipButton } from "@/components/tooltip-button"
import { Sparkles, TagPlus } from "lucide-react"
import { useTranslations } from "next-intl"
import useMarkStore from "@/stores/mark"
import { useSettingsDialogStore } from "@/stores/settings-dialog"
import { OrganizeNotes, type OrganizeNotesHandle } from "./organize-notes"
import { useEffect, useRef } from "react"
import { MarkFilterPopover } from "./mark-filter-popover"
import { MarkMoreMenu } from "./mark-more-menu"
import emitter from "@/lib/emitter"
import { EmitterRecordEvents } from "@/config/emitters"
import { useDesktopOnboardingStore } from '@/stores/desktop-onboarding'

export function MarkActions() {
  const t = useTranslations('record.mark')
  const { initRecordFilters } = useMarkStore()
  const organizeRef = useRef<OrganizeNotesHandle>(null)

  useEffect(() => {
    initRecordFilters()
  }, [initRecordFilters])

  const handleToggleTrash = () => {
    useSettingsDialogStore.getState().openSettings('trash')
  }

  const handleNewTag = () => {
    emitter.emit(EmitterRecordEvents.openNewTag)
  }

  const handleOrganize = () => {
    const organizer = organizeRef.current
    if (!organizer) return
    const onboarding = useDesktopOnboardingStore.getState()
    if (onboarding.attempt?.step !== 'organize-note') {
      organizer.openOrganize()
      return
    }
    const request = onboarding.organizeRequest
    if (request?.id !== onboarding.attempt.id) return
    onboarding.consumeOrganizeRequest(request.id)
    organizer.openPractice(request)
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <TooltipButton
        icon={<TagPlus className="h-4 w-4" />}
        tooltipText={t('tag.newTag')}
        onClick={handleNewTag}
        variant="ghost"
        side="bottom"
      />
      <MarkFilterPopover />
      <TooltipButton
        buttonId="onboarding-target-organize-notes"
        icon={<Sparkles className="h-4 w-4" />}
        tooltipText={t('toolbar.organizeNotes')}
        onClick={handleOrganize}
        variant="ghost"
        side="bottom"
      />
      <MarkMoreMenu trashState={false} onToggleTrash={handleToggleTrash} />
      <OrganizeNotes ref={organizeRef} />
    </div>
  )
}
