'use client'

import { useEffect, useId } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  initSchedulePreferences,
  missedRunModes,
  notificationModes,
  saveSchedulePreference,
  useSchedulePreferences,
} from '@/lib/chat-schedule/preferences'
import useSettingStore from '@/stores/setting'
import { ModelSelect } from '@/app/core/setting/components/model-select'

export default function ScheduleDefaults() {
  const t = useTranslations('scheduleSettings')
  const schedule = useTranslations('record.chat.schedule')
  const values = useSchedulePreferences()
  const configs = useSettingStore((state) => state.aiModelList)
  const id = useId()

  useEffect(() => {
    void initSchedulePreferences()
  }, [])

  function save(key: keyof typeof values, value: string) {
    void saveSchedulePreference(key, value).catch(() => toast.error(t('saveFailed')))
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="ml-auto" title={t('title')} aria-label={t('title')}>
          <SlidersHorizontal />
          <span className="hidden sm:inline">{t('title')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm font-medium">
          {schedule('model')}
          <ModelSelect
            modelKey="primaryModel"
            configs={configs}
            persistSelection={false}
            emptyLabel={schedule('primary')}
            clearTooltip={schedule('primary')}
            value={values.modelId ?? ''}
            onValueChange={(value) => save('modelId', value)}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={id + '-notify'}>{schedule('notifications')}</Label>
            <ResponsiveSelect
              id={id + '-notify'}
              title={schedule('notifications')}
              value={values.notify}
              className="w-full"
              options={notificationModes.map((value) => ({ value, label: schedule(`notify.${value}`) }))}
              onValueChange={(value) => save('notify', value)}
            />
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={id + '-missed'}>{schedule('missedRuns')}</Label>
            <ResponsiveSelect
              id={id + '-missed'}
              title={schedule('missedRuns')}
              value={values.missed}
              className="w-full"
              options={missedRunModes.map((value) => ({ value, label: schedule(`missed.${value}`) }))}
              onValueChange={(value) => save('missed', value)}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
