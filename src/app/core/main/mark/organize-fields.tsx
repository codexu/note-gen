'use client'

import dayjs from 'dayjs'
import { memo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown, Search, Tags } from 'lucide-react'
import type { Mark } from '@/db/marks'
import type { ChatUiDomainOptions } from '@/lib/chat-ui/domain'
import type { OrganizeAnchor } from '@/lib/emitter'
import { Button } from '@/components/ui/button'
import { AudioPlayer } from '@/components/audio-player'
import { LocalImage } from '@/components/local-image'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getMarkListItemContent } from './mark-list-item-content'
import { getRecordImageSrc } from './record-image-asset'
import type { Target } from './organize-save'

export function Choice({ label, value, items, onChange }: {
  label: string
  value: string
  items: { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="w-full min-w-0"><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent position="popper" className="max-h-72 max-w-[var(--radix-select-trigger-width)]">
        {items.map(item => <SelectItem value={item.value} key={item.value}><span className="break-all">{item.label}</span></SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function OrganizeTagPicker({ options, total, selected, onChange, disabled }: {
  options: { path: string; count: number }[]
  total: number
  selected: string[]
  onChange: (paths: string[]) => void
  disabled: boolean
}) {
  const t = useTranslations('record')
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase()
  const matches = options.filter(({ path }) => path.toLocaleLowerCase().includes(query))
  const all = t('mark.toolbar.allTags')
  const first = options.find(item => item.path === selected[0])
  // Starting from an empty list tag must not leave a hidden checkbox selected.
  const active = first ? selected : []
  const label = selected.length ? first?.path ?? t('mark.todo.selectTag') : all
  const count = selected.length ? first?.count : total
  return (
    <Popover modal onOpenChange={open => { if (!open) setSearch('') }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className="w-full min-w-0 justify-start font-normal"
          aria-label={`${t('mark.toolbar.filter.tag')} · ${label}`} title={selected.length > 1 ? selected.join(' · ') : label}>
          <Tags className="text-muted-foreground" />
          <span className="truncate">{label}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {selected.length > 1 ? `+${selected.length - 1}` : count}
          </span>
          <ChevronDown className="ml-auto text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={t('mark.toolbar.filter.tag')}
        className="max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] min-w-[min(16rem,85vw)] gap-1 p-2">
        {options.length > 8 && <Input value={search} onChange={event => setSearch(event.target.value)}
          aria-label={t('tagging.searchTags')} placeholder={t('tagging.searchTags')} />}
        <div className="flex items-center justify-between gap-2">
          <Button type="button" size="sm" variant={selected.length ? 'ghost' : 'secondary'} disabled={disabled}
            aria-pressed={!selected.length} onClick={() => { setSearch(''); onChange([]) }}>
            {all}<span className="text-xs tabular-nums text-muted-foreground">{total}</span>
          </Button>
          <span className="pr-1 text-xs text-muted-foreground">{t('tagging.any')}</span>
        </div>
        <div className="min-h-0 max-h-56 overflow-y-auto overscroll-contain">
          {matches.map(({ path, count }) => (
            <Label key={path} className="min-h-9 cursor-pointer rounded-md px-2 py-1 font-normal hover:bg-muted">
              <Checkbox disabled={disabled} checked={active.includes(path)} onCheckedChange={checked =>
                onChange(checked ? [...active, path] : active.filter(value => value !== path))} />
              <span className="min-w-0 flex-1 break-all">{path}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
            </Label>
          ))}
          {!matches.length && <p className="p-2 text-xs text-muted-foreground">{t('mark.tag.noResults')}</p>}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export const RecordChoices = memo(function RecordChoices({ records, checked, invalid, change }: {
  records: Mark[]
  checked?: Set<number>
  invalid?: Set<number>
  change?: (ids: Set<number>) => void
}) {
  const t = useTranslations('record.chat.note')
  const type = useTranslations('record.mark.type')
  const [limit, setLimit] = useState(50)
  const [expanded, setExpanded] = useState(new Set<number>())
  function toggle(ids: number[], include: boolean) {
    const next = new Set(checked)
    for (const id of ids) {
      if (include && !invalid?.has(id)) next.add(id)
      else next.delete(id)
    }
    change?.(next)
  }
  return (
    <div>
      {change && <div className="flex justify-end gap-1 py-1">
        <Button variant="ghost" size="xs" onClick={() => toggle(records.map(item => item.id), true)}>{t('selectAllRecords')}</Button>
        <Button variant="ghost" size="xs" onClick={() => change(new Set())}>{t('clearRecordSelection')}</Button>
      </div>}
      <div className="max-h-64 divide-y overflow-y-auto rounded-lg border">
        {!records.length && <p className="p-4 text-center text-muted-foreground">{t('previewEmpty')}</p>}
        {records.slice(0, limit).map(record => {
          const disabled = invalid?.has(record.id)
          const title = getMarkListItemContent(record).title.slice(0, 120)
          const image = getRecordImageSrc(record)
          return (
            <div className="flex items-start gap-2 p-2.5" key={record.id}>
              {change && <Checkbox className="mt-0.5" aria-label={title || type(record.type)}
                checked={checked?.has(record.id) && !disabled} disabled={disabled}
                onCheckedChange={value => toggle([record.id], value === true)} />}
              <details className="group min-w-0 flex-1" open={expanded.has(record.id)} onToggle={event => {
                const open = event.currentTarget.open
                setExpanded(previous => {
                  if (previous.has(record.id) === open) return previous
                  const next = new Set(previous)
                  if (open) next.add(record.id)
                  else next.delete(record.id)
                  return next
                })
              }}>
                <summary className="flex cursor-pointer list-none items-center gap-2 text-xs">
                  <span className="shrink-0 text-muted-foreground">{type(record.type)} · {dayjs(record.createdAt).format('MM-DD HH:mm')}</span>
                  <span className="truncate">{title || record.url}</span>
                  <ChevronDown className="ml-auto size-3 shrink-0 group-open:rotate-180" />
                </summary>
                {expanded.has(record.id) && <div className="mt-2 max-h-52 overflow-y-auto text-xs break-all whitespace-pre-wrap select-text">
                  {image && <LocalImage src={image} alt={title} className="mb-2 max-h-40 w-auto rounded-md object-contain" />}
                  {record.type === 'recording' && record.url && <AudioPlayer audioPath={record.url} />}
                  {[...new Set([record.desc, record.content, record.type === 'link' ? record.url : ''])].filter(Boolean).join('\n')}
                </div>}
                {disabled && <span className="text-xs text-muted-foreground">{t('noMaterial')}</span>}
              </details>
            </div>
          )
        })}
        {limit < records.length && <Button variant="ghost" className="w-full" onClick={() => setLimit(limit + 50)}>{t('showMore')}</Button>}
      </div>
    </div>
  )
})

export function OutputFields({ mode, folder, append, anchor, options, onMode, onFolder, onAppend, practice, pickerFailed, retryPicker }: {
  mode: Target['mode']
  folder: string
  append?: string
  anchor?: OrganizeAnchor
  options?: ChatUiDomainOptions
  onMode: (mode: Target['mode']) => void
  onFolder: (folder: string) => void
  onAppend: (path: string) => void
  practice: boolean
  pickerFailed: boolean
  retryPicker: () => void
}) {
  const t = useTranslations('record.chat.note')
  const [search, setSearch] = useState('')
  const folders = options?.folders.filter(item => item.value !== '.') ?? []
  if (folder && !folders.some(item => item.value === folder)) folders.unshift({ label: folder, value: folder })
  const notes = options?.notes.filter(item => item.value.toLowerCase().includes(search.trim().toLowerCase()))
  return (
    <div className="space-y-2">
      <Label>{t('saveFolder')}</Label>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
        {!practice && <Choice label={t('destination')} value={mode} onChange={value => onMode(value as Target['mode'])}
          items={[
            { value: 'new', label: t('newNote') },
            { value: 'append', label: t('append') },
            ...(anchor ? [{ value: 'cursor', label: t('cursor') }] : []),
          ]} />}
        {mode === 'new' && <Choice label={t('saveFolder')} value={folder || '.'} onChange={value => onFolder(value === '.' ? '' : value)}
          items={[{ value: '.', label: t('saveFolderRoot') }, ...folders]} />}
        {mode === 'cursor' && <span className="self-center truncate text-muted-foreground" title={anchor?.path}>{anchor?.path}</span>}
        {mode === 'append' && <div className="relative">
          <Search className="absolute top-2 left-2 size-4 text-muted-foreground" />
          <Input className="pl-8" value={search} onChange={event => {
            setSearch(event.target.value)
            if (append) onAppend('')
          }} placeholder={t('findNote')} />
        </div>}
      </div>
      {mode !== 'cursor' && pickerFailed && <div className="flex items-center gap-2 text-xs text-destructive">
        {t('pickerError')}<Button size="xs" variant="outline" onClick={retryPicker}>{t('reloadPicker')}</Button>
      </div>}
      {mode === 'append' && !pickerFailed && <>
        {append && <div className="truncate text-xs" title={append}>{t('append')} · {append}</div>}
        <div className="max-h-32 overflow-y-auto rounded-md border">
          {notes?.slice(0, 100).map(item =>
            <button key={item.value} className="block w-full truncate px-3 py-1.5 text-start text-xs hover:bg-accent aria-pressed:bg-accent"
              title={item.label} aria-pressed={append === item.value} onClick={() => onAppend(item.value)}>{item.label}</button>)}
          {!notes?.length && <p className="p-2 text-xs text-muted-foreground">{options ? t('noNotes') : t('preparing')}</p>}
          {notes && notes.length > 100 && <p className="p-2 text-xs text-muted-foreground">{t('refineSearch')}</p>}
        </div>
      </>}
    </div>
  )
}
