import { useInputsChanged } from '@/hooks/use-inputs-changed'
import { TooltipButton } from "@/components/tooltip-button"
import { Button } from "@/components/ui/button"
import { useTranslations } from 'next-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer"
import { toast } from '@/hooks/use-toast'
import { insertMark } from "@/db/marks"
import useTagStore from "@/stores/tag"
import { CheckSquare } from "lucide-react"
import { useState, useCallback, useEffect, useRef } from "react"
import emitter from "@/lib/emitter"
import { useIsMobileApp } from '@/hooks/use-mobile'
import { isMobileDevice as checkIsMobileDevice } from '@/lib/check'
import { TodoForm, TodoFormData } from "./todo-form"
import { useRecordCompletion } from './use-record-completion'
import useSettingStore from '@/stores/setting'
import { getRecordSaveTagIdFromTags } from '@/lib/record-save-target'

export function ControlTodo({ shortcut }: { shortcut?: string } = {}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [formData, setFormData] = useState<TodoFormData>({
    title: '',
    description: '',
    priority: 'medium'
  })
  const isMobile = useIsMobileApp() || checkIsMobileDevice()
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const completeRecord = useRecordCompletion()

  const { currentTagId, tags, fetchTags, initTags } = useTagStore()
  const [creatingTag, setCreatingTag] = useState(false)
  const [selectedTagId, setSelectedTagId] = useState<number>(currentTagId)

  const submitting = useRef(false)
  const [saving, setSaving] = useState(false)

  const canSubmit = !creatingTag && !saving && !!formData.title.trim() && tags.some(tag => tag.id === selectedTagId)

  async function handleSuccess() {
    if (!canSubmit || submitting.current) return
    submitting.current = true
    setSaving(true)
    try {
      await createTodo()
    } catch (error) {
      toast({ title: t('common.error'), description: String(error), variant: 'destructive' })
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  async function createTodo() {
    const todoData = {
      title: formData.title.trim(),
      description: formData.description.trim(),
      priority: formData.priority
    }

    const result = await insertMark({
      tagId: selectedTagId,
      type: 'todo',
      desc: formData.title.trim(),
      content: JSON.stringify(todoData),
      url: ''
    })
    const markId = Number(result.lastInsertId || 0) || null

    setFormData({
      title: '',
      description: '',
      priority: 'medium'
    })
    setOpen(false)
    await completeRecord({
      markId,
      tagId: selectedTagId,
      typeLabel: t('record.mark.type.todo'),
    })
  }

  const handleOpen = useCallback(() => {
    setOpen(true)
  }, [])

  const handleOpenChange = useCallback((open: boolean) => {
    if (!submitting.current) setOpen(open)
  }, [])

  useEffect(() => {
    emitter.on('toolbar-shortcut-todo', handleOpen)
    return () => {
      emitter.off('toolbar-shortcut-todo', handleOpen)
    }
  }, [handleOpen])

  // Sync selectedTagId with currentTagId when dialog opens
  if (useInputsChanged([open]) && !open) setCreatingTag(false)

  useEffect(() => {
    if (!open) return

    let cancelled = false
    const prepareTags = async () => {
      await initTags()
      await fetchTags()
      if (!cancelled) {
        const tagState = useTagStore.getState()
        const settingState = useSettingStore.getState()
        setSelectedTagId(getRecordSaveTagIdFromTags({
          mode: settingState.recordSaveTargetMode,
          currentTagId: tagState.currentTagId,
          lastTagId: settingState.lastRecordTagId,
          fixedTagId: settingState.fixedRecordTagId,
          tagIds: tagState.tags.map((tag) => tag.id),
        }))
      }
    }

    void prepareTags()
    return () => {
      cancelled = true
    }
  }, [fetchTags, initTags, open])

  const formContent = (
    <TodoForm
      mode="create"
      data={formData}
      onChange={setFormData}
      autoFocus={!isMobile}
      titleInputRef={titleInputRef}
      selectedTagId={selectedTagId}
      onTagChange={setSelectedTagId}
      onCreatingTagChange={setCreatingTag}
      tags={tags}
      showTagSelector={true}
      onSubmit={handleSuccess}
      onCancel={() => setOpen(false)}
    />
  )

  return (
    <>
      {isMobile ? (
        <Drawer open={open} onOpenChange={handleOpenChange}>
          <DrawerTrigger asChild>
            <TooltipButton shortcut={shortcut} icon={<CheckSquare />} tooltipText={t('record.mark.type.todo')} />
          </DrawerTrigger>
          <DrawerContent
            onOpenAutoFocus={event => {
              event.preventDefault()
              titleInputRef.current?.focus({ preventScroll: true })
            }}
            onEscapeKeyDown={event => { if (creatingTag) event.preventDefault() }}
          >
            <DrawerHeader className="[.mobile-keyboard-open_&]:py-2">
              <DrawerTitle>{t('record.mark.todo.title')}</DrawerTitle>
              <DrawerDescription className="[.mobile-keyboard-open_&]:sr-only">
                {t('record.mark.todo.description')}
              </DrawerDescription>
            </DrawerHeader>
            <div inert={saving} className="px-4">
              {formContent}
            </div>
            <DrawerFooter className="[.mobile-keyboard-open_&]:py-2">
              <Button
                type="submit"
                onClick={handleSuccess}
                disabled={!canSubmit}
                className="w-full"
              >
                {t('record.mark.todo.save')}
              </Button>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={open} onOpenChange={handleOpenChange}>
          <DialogTrigger asChild>
            <TooltipButton shortcut={shortcut} icon={<CheckSquare />} tooltipText={t('record.mark.type.todo')} />
          </DialogTrigger>
          <DialogContent onEscapeKeyDown={event => { if (creatingTag) event.preventDefault() }} className="min-w-full md:min-w-[650px]">
            <DialogHeader>
              <DialogTitle>{t('record.mark.todo.title')}</DialogTitle>
              <DialogDescription>
                {t('record.mark.todo.description')}
              </DialogDescription>
            </DialogHeader>
            {formContent}
            <DialogFooter>
              <Button
                type="submit"
                onClick={handleSuccess}
                disabled={!canSubmit}
              >
                {t('record.mark.todo.save')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
