'use client'

import { useState } from 'react'
import { format, isValid, parseISO, startOfDay } from 'date-fns'
import { CalendarDays, Check, ChevronDown, Clock } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { enUS, zhCN } from 'react-day-picker/locale'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Field, FieldGroup, FieldTitle } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

const triggerClass = 'w-full min-w-0 justify-start tabular-nums pointer-coarse:h-11'
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'))
const hours = minutes.slice(0, 24)

function focusTime(event: Event) {
  if (!(event.target instanceof HTMLElement)) return
  const items = event.target.querySelectorAll<HTMLButtonElement>('[aria-checked="true"]')
  if (!items.length) return
  event.preventDefault()
  // Scroll each column independently without moving the conversation behind it.
  items.forEach(item => {
    const viewport = item.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
    if (viewport) viewport.scrollTop = item.offsetTop - (viewport.clientHeight - item.offsetHeight) / 2
  })
  items[0].focus({ preventScroll: true })
}

function TimeColumn({ label, options, value, onChange }: {
  label: string
  options: string[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Field className="min-w-0 gap-1">
      <FieldTitle className="justify-center">{label}</FieldTitle>
      <ScrollArea className="h-[clamp(5rem,calc(var(--radix-popover-content-available-height,19rem)-6rem),13rem)] **:data-[slot=scroll-area-viewport]:overscroll-contain">
        <ToggleGroup type="single" orientation="vertical" spacing={1} role="radiogroup" aria-label={label} aria-orientation="vertical"
          className="relative w-full flex-col p-1 pr-3" value={value} onValueChange={next => { if (next) onChange(next) }}>
          {options.map(option => (
            <ToggleGroupItem key={option} value={option} className="relative w-full tabular-nums pointer-coarse:h-11">
              {option}
              {value === option && <Check aria-hidden="true" className="absolute right-1 size-3" />}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </ScrollArea>
    </Field>
  )
}

export function ScheduleTimePicker({ id, value, onChange }: {
  id: string
  value: string
  onChange: (time: string) => void
}) {
  const t = useTranslations('record.chat.schedule')
  const common = useTranslations('common')
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('09:00')
  const [hour, minute] = draft.split(':')
  return (
    <Popover modal open={open} onOpenChange={next => {
      if (next) setDraft(value || '09:00')
      setOpen(next)
    }}>
      <PopoverTrigger asChild>
        <Button type="button" id={id} variant="outline" className={triggerClass}
          aria-label={`${t('time')} ${value || t('pickTime')}`}>
          <Clock data-icon="inline-start" className="text-muted-foreground" />
          <span className="truncate">{value || t('pickTime')}</span>
          <ChevronDown data-icon="inline-end" className="ml-auto text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={t('pickTime')} onOpenAutoFocus={focusTime} collisionPadding={8}
        className="w-52 max-w-[calc(100vw-1rem)] max-h-(--radix-popover-content-available-height) overflow-y-auto">
        <FieldGroup className="grid grid-cols-2 gap-2">
          <TimeColumn label={t('hour')} options={hours} value={hour} onChange={next => setDraft(`${next}:${minute}`)} />
          <TimeColumn label={t('minute')} options={minutes} value={minute} onChange={next => setDraft(`${hour}:${next}`)} />
        </FieldGroup>
        <Button type="button" className="pointer-coarse:h-11" onClick={() => {
          onChange(draft)
          setOpen(false)
        }}>
          {common('confirm')} {draft}
        </Button>
      </PopoverContent>
    </Popover>
  )
}

export function ScheduleDatePicker({ id, value, onChange, optional }: {
  id: string
  value?: string
  onChange: (date: string) => void
  optional?: boolean
}) {
  const t = useTranslations('record.chat.schedule')
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const today = startOfDay(new Date())
  const date = value ? parseISO(value) : undefined
  const selected = date && isValid(date) && date >= today ? date : undefined
  function choose(next: string) {
    onChange(next)
    setOpen(false)
  }
  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" id={id} variant="outline" className={triggerClass}
          aria-label={`${t(optional ? 'endDate' : 'date')} ${value || t('pickDate')}`}>
          <CalendarDays data-icon="inline-start" className="text-muted-foreground" />
          <span className="truncate">{value || t('pickDate')}</span>
          <ChevronDown data-icon="inline-end" className="ml-auto text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={t('pickDate')} collisionPadding={8}
        className="w-auto max-h-(--radix-popover-content-available-height) gap-0 overflow-y-auto p-0">
        <Calendar mode="single" required autoFocus locale={locale.startsWith('zh') ? zhCN : enUS}
          selected={selected} defaultMonth={selected ?? today} startMonth={today} disabled={{ before: today }}
          className="[--cell-size:min(2.25rem,12vw)]" onSelect={day => choose(format(day, 'yyyy-MM-dd'))} />
        {optional && value && (
          <Button type="button" variant="ghost" className="m-2 mt-0 pointer-coarse:h-11" onClick={() => choose('')}>
            {t('clearDate')}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
