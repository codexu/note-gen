'use client'

import { useEffect, useId } from 'react'
import { BotMessageSquare, CalendarClock, ChevronDown } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import {
  initSchedulePreferences, missedRunModes, notificationModes, saveSchedulePreference, useSchedulePreferences,
} from '@/lib/chat-schedule/preferences'
import useSettingStore from '@/stores/setting'

import { SettingType } from '../components/setting-base'
import { ModelSelect } from '../components/model-select'
import { AiSettings } from './ai-settings'

function ScheduleDefaults() {
  const t = useTranslations('scheduleSettings')
  const schedule = useTranslations('record.chat.schedule')
  const values = useSchedulePreferences()
  const configs = useSettingStore(state => state.aiModelList)
  const id = useId()

  useEffect(() => { void initSchedulePreferences() }, [])

  function save(key: keyof typeof values, value: string) {
    void saveSchedulePreference(key, value).catch(() => toast.error(t('saveFailed')))
  }

  return (
    <Collapsible className="min-w-0 rounded-lg border">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg px-4 py-3 text-left text-sm font-medium hover:bg-muted/50 [&[data-state=open]>svg:last-child]:rotate-180">
        <CalendarClock className="size-4 text-muted-foreground" />
        {t('title')}
        <ChevronDown className="ml-auto size-4 text-muted-foreground" />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid min-w-0 gap-4 px-4 pb-4">
        <p className="text-sm text-muted-foreground">{t('description')}</p>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm font-medium">
          {schedule('model')}
          <ModelSelect
            modelKey="primaryModel" configs={configs} persistSelection={false}
            emptyLabel={schedule('primary')} clearTooltip={schedule('primary')} value={values.modelId ?? ''}
            onValueChange={value => save('modelId', value)}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={id + '-notify'}>{schedule('notifications')}</Label>
            <ResponsiveSelect
              id={id + '-notify'} title={schedule('notifications')} value={values.notify} className="w-full"
              options={notificationModes.map(value => ({ value, label: schedule(`notify.${value}`) }))}
              onValueChange={value => save('notify', value)}
            />
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={id + '-missed'}>{schedule('missedRuns')}</Label>
            <ResponsiveSelect
              id={id + '-missed'} title={schedule('missedRuns')} value={values.missed} className="w-full"
              options={missedRunModes.map(value => ({ value, label: schedule(`missed.${value}`) }))}
              onValueChange={value => save('missed', value)}
            />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export default function AiPage({ mobile = false }: { mobile?: boolean }) {
  const t = useTranslations('settings.ai')
  return (
    <SettingType id="ai" icon={<BotMessageSquare />} title={t('title')} desc={t('desc')}>
      <ScheduleDefaults />
      <AiSettings mobile={mobile} />
    </SettingType>
  )
}
