'use client'

import { type CSSProperties, type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'

import { useTranslations } from 'next-intl'
import { MobileSearchField } from '@/app/mobile/components/mobile-search-field'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'

export type ResponsiveSelectOption = {
  value: string
  label: ReactNode
  disabled?: boolean
  searchText?: string
  group?: string
}

interface ResponsiveSelectProps {
  title: string
  value: string
  options: ResponsiveSelectOption[]
  onValueChange: (value: string) => void
  disabled?: boolean
  describedBy?: string
  id?: string
  className?: string
  placeholder?: ReactNode
  appearance?: 'default' | 'inline'
  triggerContent?: ReactNode
  showChevron?: boolean
}

export function ResponsiveSelect({
  title,
  value,
  options,
  onValueChange,
  disabled,
  describedBy,
  id,
  className,
  placeholder,
  appearance = 'default',
  triggerContent,
  showChevron = true,
}: ResponsiveSelectProps) {
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const t = useTranslations()
  const positionOptions = useCallback(() => {
    const list = listRef.current
    if (!open || !list) return
    const selected = list.querySelector<HTMLElement>('[aria-pressed="true"]')
    list.scrollTop = !query.trim() && selected
      ? selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2
      : 0
  }, [open, query])

  useLayoutEffect(positionOptions, [positionOptions])
  const inlineTriggerStyle: CSSProperties | undefined = appearance === 'inline'
    ? {
        width: 'auto',
        minWidth: 0,
        height: 'auto',
        border: 0,
        borderRadius: 0,
        background: 'transparent',
        padding: 0,
        color: 'inherit',
        fontSize: 'inherit',
        fontWeight: 'inherit',
        lineHeight: 'inherit',
        boxShadow: 'none',
      }
    : undefined
  const selectedOption = useMemo(
    () => options.find(option => option.value === value),
    [options, value],
  )

  if (!isMobile) {
    const groups = Array.from(new Set(options.map(option => option.group || '')))
    return (
      <Select value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger
          id={id}
          aria-describedby={describedBy}
          className={className}
          style={inlineTriggerStyle}
          title={title}
          aria-label={title}
          showChevron={showChevron}
        >
          {triggerContent
            ? <SelectValue>{triggerContent}</SelectValue>
            : <SelectValue placeholder={placeholder} />}
        </SelectTrigger>
        <SelectContent>
          {groups.map(group => (
            <SelectGroup key={group || 'default'}>
              {group ? <SelectLabel>{group}</SelectLabel> : null}
              {options.filter(option => (option.group || '') === group).map(option => (
                <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    )
  }

  const searchable = options.length >= 10
  const words = searchable ? query.trim().toLocaleLowerCase().split(/\s+/) : []
  const matches = searchable && query.trim() ? options.filter(option => {
    const label = option.searchText ?? (typeof option.label === 'string' ? option.label : '')
    const text = [label, option.value, option.group].join(' ').toLocaleLowerCase()
    return words.every(word => text.includes(word))
  }) : options

  return (
    <Drawer open={open} onOpenChange={next => {
      if (next) setQuery('')
      setOpen(next)
    }}>
      <DrawerTrigger asChild>
        <Button
          data-mobile-select=""
          id={id}
          type="button"
          variant={appearance === 'inline' ? 'ghost' : 'outline'}
          disabled={disabled}
          className={cn(
            appearance === 'inline' ? 'w-auto justify-start' : 'h-11 w-full min-w-0 justify-between px-3 font-normal',
            className,
          )}
          style={inlineTriggerStyle}
          title={title}
          aria-describedby={describedBy}
        >
          <span className="sr-only">{title}</span>
          <span className={cn('flex min-w-0 items-center truncate', !selectedOption && 'text-muted-foreground')}>
            {triggerContent ?? selectedOption?.label ?? placeholder}
          </span>
          {showChevron && <ChevronDown aria-hidden />}
        </Button>
      </DrawerTrigger>
      <DrawerContent aria-describedby={undefined} onOpenAutoFocus={event => {
        event.preventDefault()
        const root = event.currentTarget
        if (!(root instanceof HTMLElement)) return
        positionOptions()
        root.querySelector<HTMLElement>('[data-close-picker]')?.focus({ preventScroll: true })
      }}>
        <DrawerHeader className="gap-2 px-3 py-2">
          <div className="flex min-h-11 items-center gap-2">
            <DrawerTitle className="min-w-0 flex-1 wrap-anywhere pl-2 text-left">{title}</DrawerTitle>
            <Button type="button" data-close-picker variant="ghost" size="icon" aria-label={t('common.cancel')}
              onClick={() => setOpen(false)}><X /></Button>
          </div>
          {searchable && <MobileSearchField value={query} onChange={setQuery} placeholder={t('settings.mobile.searchOptions')} />}
        </DrawerHeader>
        <div ref={listRef} data-options data-vaul-no-drag role="group" aria-label={title} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[calc(0.5rem+var(--mobile-safe-bottom,env(safe-area-inset-bottom)))]">
          {!matches.length && <p role="status" className="p-6 text-center text-muted-foreground">{t('settings.mobile.noOptions')}</p>}
          {matches.map((option, index) => (
            <div key={option.value}>
              {option.group && option.group !== matches[index - 1]?.group && (
                <p className="px-3 pt-3 pb-1 text-sm font-medium text-muted-foreground">{option.group}</p>
              )}
              <Button type="button" variant="ghost" disabled={disabled || option.disabled}
                aria-pressed={option.value === value}
                className="h-auto min-h-12 w-full justify-start px-3 py-3 text-left text-base font-normal whitespace-normal aria-pressed:bg-muted"
                onClick={() => {
                  setOpen(false)
                  if (option.value !== value) {
                    mobileHaptic('selection')
                    onValueChange(option.value)
                  }
                }}>
                <span className="min-w-0 flex-1 wrap-anywhere">{option.label}</span>
                {option.value === value && <Check className="ml-auto text-primary" aria-hidden />}
              </Button>
            </div>
          ))}
        </div>
      </DrawerContent>
    </Drawer>
  )
}
