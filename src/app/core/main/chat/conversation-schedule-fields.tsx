'use client'

import { createContext, useContext, useId, type ReactNode } from 'react'
import { defineCatalog, type Spec } from '@json-render/core'
import { defineRegistry, JSONUIProvider, Renderer } from '@json-render/react'
import { schema } from '@json-render/react/schema'
import { z } from 'zod'
import { addDays, format } from 'date-fns'
import { FolderOpen, ShieldCheck, SlidersHorizontal, type LucideIcon } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { ModelSelect } from '@/app/core/setting/components/model-select'
import { ResponsiveSelect } from '@/components/responsive-select'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { ScheduleDraft } from '@/lib/chat-schedule/plan'
import { missedRunModes, notificationModes } from '@/lib/chat-schedule/preferences'
import useSettingStore from '@/stores/setting'
import { ScheduleOutput } from './conversation-schedule-output'
import { ScheduleDatePicker, ScheduleTimePicker } from './schedule-pickers'

type Change = (patch: Partial<ScheduleDraft>) => void
const frequencies = ['once', 'interval', 'daily', 'weekdays', 'weekly', 'monthly'] as const
const monthDays = [-1, ...Array.from({ length: 31 }, (_, index) => index + 1)]

function Choice<T extends string | number>({ label, value, options, name, select }: {
  label: string
  value: T
  options: readonly T[]
  name: (value: T) => string
  select: (value: T) => void
}) {
  const id = useId()
  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">{label}</FieldLabel>
      <ResponsiveSelect
        id={id} title={label} value={String(value)} className="w-full min-w-0 pointer-coarse:h-11"
        options={options.map(option => ({ value: String(option), label: name(option) }))}
        onValueChange={key => {
          const item = options.find(option => String(option) === key)
          if (item !== undefined) select(item)
        }}
      />
    </Field>
  )
}

function TimingFields({ draft, change }: { draft: ScheduleDraft; change: Change }) {
  const t = useTranslations('record.chat.schedule')
  const locale = useLocale()
  const { frequency } = draft
  const id = useId()
  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid min-w-0 items-end gap-3 @[16rem]:grid-cols-2">
        <Choice
          label={t('repeat')} value={frequency} options={frequencies}
          name={key => t(`frequency.${key}`)}
          select={key => change({
            frequency: key,
            time: key === 'interval' && !draft.time ? '09:00' : draft.time,
            date: draft.date ?? format(addDays(new Date(), 1), 'yyyy-MM-dd'),
            endDate: key === 'once' ? undefined : draft.endDate,
            stopWhen: key === 'once' ? undefined : draft.stopWhen,
          })}
        />
        {frequency === 'interval' ? (
          <Field className="min-w-0">
            <FieldLabel htmlFor={id + '-hours'} className="text-xs text-muted-foreground">{t('hours')}</FieldLabel>
            <Input
              id={id + '-hours'} type="number" inputMode="numeric" min={1} max={8760}
              className="pointer-coarse:h-11" value={draft.intervalHours ?? ''}
              onChange={event => change({ intervalHours: event.target.value ? Number(event.target.value) : undefined })}
            />
          </Field>
        ) : (
          <Field className="min-w-0">
            <FieldLabel htmlFor={id + '-time'} className="text-xs text-muted-foreground">{t('time')}</FieldLabel>
            <ScheduleTimePicker id={id + '-time'} value={draft.time} onChange={time => change({ time })} />
          </Field>
        )}
      </div>
      {frequency === 'once' && (
        <Field className="min-w-0">
          <FieldLabel htmlFor={id + '-date'} className="text-xs text-muted-foreground">{t('date')}</FieldLabel>
          <ScheduleDatePicker id={id + '-date'} value={draft.date} onChange={date => change({ date })} />
        </Field>
      )}
      {frequency === 'weekly' && (
        <ToggleGroup
          type="multiple" variant="outline" spacing={1} className="grid w-full grid-cols-7"
          aria-label={t('days')} value={draft.weekdays?.map(String) ?? []}
          onValueChange={days => change({ weekdays: days.map(Number) })}
        >
          {[1, 2, 3, 4, 5, 6, 0].map(day => {
            const date = new Date(2023, 0, day + 1)
            return (
              <ToggleGroupItem key={day} value={String(day)} aria-label={date.toLocaleDateString(locale, { weekday: 'long' })}
                className="min-w-0 px-0 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground pointer-coarse:h-11">
                <span className="@[16rem]:hidden">{date.toLocaleDateString(locale, { weekday: 'narrow' })}</span>
                <span className="hidden @[16rem]:inline">{date.toLocaleDateString(locale, { weekday: 'short' })}</span>
              </ToggleGroupItem>
            )
          })}
        </ToggleGroup>
      )}
      {frequency === 'monthly' && (
        <>
          <Choice label={t('monthDay')} value={draft.monthDay ?? 1} options={monthDays}
            name={day => day === -1 ? t('lastDay') : t('monthlyDay', { day })}
            select={monthDay => change({ monthDay })} />
          {(draft.monthDay ?? 0) > 28 && <p className="text-xs text-muted-foreground">{t('shortMonth')}</p>}
        </>
      )}
    </div>
  )
}

function AdvancedFields({ draft, change }: { draft: ScheduleDraft; change: Change }) {
  const t = useTranslations('record.chat.schedule')
  const configs = useSettingStore(state => state.aiModelList)
  const id = useId()
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{t('model')}</span>
        <ModelSelect
          modelKey="primaryModel" configs={configs} persistSelection={false}
          emptyLabel={t('primary')} clearTooltip={t('primary')} value={draft.modelId ?? ''}
          onValueChange={modelId => change({ modelId: modelId || undefined })}
        />
      </div>
      <div className="grid gap-3 @[24rem]:grid-cols-2">
        <Choice label={t('notifications')} options={notificationModes} value={draft.notify}
          name={key => t(`notify.${key}`)} select={notify => change({ notify })} />
        <Choice label={t('missedRuns')} options={missedRunModes} value={draft.missed}
          name={key => t(`missed.${key}`)} select={missed => change({ missed })} />
      </div>
      {draft.frequency !== 'once' && (
        <>
          <Field>
            <FieldLabel htmlFor={id + '-stop'} className="text-xs text-muted-foreground">{t('stopWhen')}</FieldLabel>
            <Input id={id + '-stop'} maxLength={500} placeholder={t('stopHint')} className="pointer-coarse:h-11"
              value={draft.stopWhen ?? ''} onChange={event => change({ stopWhen: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={id + '-end'} className="text-xs text-muted-foreground">{t('endDate')}</FieldLabel>
            <ScheduleDatePicker id={id + '-end'} optional value={draft.endDate}
              onChange={endDate => change({ endDate: endDate || undefined })} />
          </Field>
        </>
      )}
    </div>
  )
}

function ScheduleSection({ name, icon: Icon, label, summary, children }: {
  name: string
  icon: LucideIcon
  label: string
  summary?: string
  children: ReactNode
}) {
  return (
    <AccordionItem value={name} className="min-w-0 not-last:border-b-0">
      <AccordionTrigger className="min-w-0 items-center gap-2 hover:no-underline pointer-coarse:min-h-11">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0">{label}</span>
          {summary && <span className="ml-auto min-w-0 text-right text-xs font-normal wrap-anywhere text-muted-foreground">{summary}</span>}
        </span>
      </AccordionTrigger>
      <AccordionContent className="pt-1 pb-4 [&_p:not(:last-child)]:mb-0">{children}</AccordionContent>
    </AccordionItem>
  )
}

// Only a live schedule proposal or the owner of an existing plan can render
// this catalog. Generic show_ui and recorded responses have no save action.
const scheduleCatalog = defineCatalog(schema, {
  components: {
    ScheduleFields: { props: z.strictObject({}), slots: ['default'] },
    ScheduleTiming: { props: z.strictObject({}) },
    TaskPrompt: { props: z.strictObject({ value: z.string() }) },
    ScheduleSections: { props: z.strictObject({}), slots: ['default'] },
    Access: { props: z.strictObject({}), slots: ['default'] },
    Permission: { props: z.strictObject({ name: z.enum(['requireWeb', 'readWorkspace']), enabled: z.boolean() }) },
    NoteOutput: { props: z.strictObject({ title: z.string(), nextAt: z.number().nullable() }) },
    ScheduleOptions: { props: z.strictObject({}) },
  },
  actions: {},
})

interface FormState {
  draft: ScheduleDraft
  change: Change
  section: string
  setSection: (value: string) => void
}

const Form = createContext<FormState | null>(null)

function useScheduleForm() {
  const form = useContext(Form)
  if (!form) throw new Error('Missing schedule form')
  return form
}

const { registry } = defineRegistry(scheduleCatalog, {
  components: {
    ScheduleFields: ({ children }) => <FieldGroup className="min-w-0 gap-4">{children}</FieldGroup>,
    ScheduleTiming: function ScheduleTiming() {
      const form = useScheduleForm()
      return <TimingFields {...form} />
    },
    TaskPrompt: function TaskPrompt({ props }) {
      const { change } = useScheduleForm()
      const t = useTranslations('record.chat.schedule')
      const id = useId()
      return (
        <Field className="min-w-0">
          <FieldLabel htmlFor={id} className="sr-only">{t('prompt')}</FieldLabel>
          <Textarea id={id} maxRows={6} maxLength={32000} value={props.value} required className="min-h-20 resize-none leading-relaxed"
            placeholder={t('example')} onChange={event => change({ prompt: event.target.value })} />
        </Field>
      )
    },
    ScheduleSections: function ScheduleSections({ children }) {
      const { section, setSection } = useScheduleForm()
      return <Accordion type="single" collapsible value={section} onValueChange={setSection}>{children}</Accordion>
    },
    Access: function Access({ children }) {
      const { draft } = useScheduleForm()
      const t = useTranslations('record.chat.schedule')
      const permissions = [draft.requireWeb && t('requireWeb'), draft.readWorkspace && t('readWorkspace')]
        .filter(Boolean).join(' · ')
      return (
        <ScheduleSection name="access" icon={ShieldCheck} label={t('access')} summary={permissions || t('none')}>
          <FieldGroup className="gap-4">{children}</FieldGroup>
        </ScheduleSection>
      )
    },
    Permission: function Permission({ props }) {
      const { name, enabled } = props
      const { change } = useScheduleForm()
      const t = useTranslations('record.chat.schedule')
      const id = useId()
      return (
        <div className="grid min-w-0 gap-1.5">
          <Field orientation="horizontal">
            <FieldLabel htmlFor={id} className="min-h-7 cursor-pointer">{t(name)}</FieldLabel>
            <Switch id={id} checked={enabled} aria-describedby={enabled ? id + '-hint' : undefined}
              onCheckedChange={checked => change({ [name]: checked })} />
          </Field>
          {enabled && <FieldDescription id={id + '-hint'} className="text-xs leading-5">{t(`${name}Hint`)}</FieldDescription>}
        </div>
      )
    },
    NoteOutput: function NoteOutput({ props }) {
      const { draft, change } = useScheduleForm()
      const t = useTranslations('record.chat.schedule')
      const destination = draft.folder === undefined ? t('chatOnly') : t('noteIn', { folder: draft.folder || t('rootFolder') })
      return (
        <ScheduleSection name="output" icon={FolderOpen} label={t('saveTo')} summary={destination}>
          <ScheduleOutput draft={draft} change={change} title={props.title} nextAt={props.nextAt} />
        </ScheduleSection>
      )
    },
    ScheduleOptions: function ScheduleOptions() {
      const form = useScheduleForm()
      const t = useTranslations('record.chat.schedule')
      const summary = form.draft.endDate && t.has('until')
        ? t('until', { date: form.draft.endDate })
        : t.has('optionsHint') ? t('optionsHint') : undefined
      return (
        <ScheduleSection name="advanced" icon={SlidersHorizontal} label={t('advanced')} summary={summary}>
          <AdvancedFields {...form} />
        </ScheduleSection>
      )
    },
  },
})

export function ScheduleFields({ draft, change, title, nextAt, section, setSection }: FormState & {
  title: string
  nextAt: number | null
}) {
  // Convert the Agent's typed tool arguments into a fixed, editable tree.
  // Permissions stay visible even when the proposal leaves them off.
  const spec: Spec = {
    root: 'form',
    elements: {
      form: { type: 'ScheduleFields', props: {}, children: ['task', 'when', 'groups'] },
      task: { type: 'TaskPrompt', props: { value: draft.prompt } },
      when: { type: 'ScheduleTiming', props: {} },
      groups: { type: 'ScheduleSections', props: {}, children: ['access', 'note', 'options'] },
      access: { type: 'Access', props: {}, children: ['web', 'workspace'] },
      web: { type: 'Permission', props: { name: 'requireWeb', enabled: !!draft.requireWeb } },
      workspace: { type: 'Permission', props: { name: 'readWorkspace', enabled: !!draft.readWorkspace } },
      note: { type: 'NoteOutput', props: { title, nextAt } },
      options: { type: 'ScheduleOptions', props: {} },
    },
  }
  return (
    <Form.Provider value={{ draft, change, section, setSection }}>
      <JSONUIProvider registry={registry} handlers={{}}>
        <Renderer registry={registry} spec={spec} />
      </JSONUIProvider>
    </Form.Provider>
  )
}
