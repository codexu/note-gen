'use client'

import { useEffect, useMemo, useState, type RefObject } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { BookOpen, ChevronDown, ListFilter } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Kbd } from '@/components/ui/kbd'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { WikiGraphNode } from './wiki-graph-model'

interface WikiGraphTopicPickerProps {
  topics: readonly WikiGraphNode[]
  value: string | null
  onValueChange: (id: string | null) => void
  shortcutScope: RefObject<HTMLElement | null>
}

const pageSize = 40
const allTopicsOption = 'all-topics'

export function WikiGraphTopicPicker({ topics, value, onValueChange, shortcutScope }: WikiGraphTopicPickerProps) {
  const t = useTranslations('wiki.folder.graph')
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const selected = topics.find(topic => topic.id === value)
  const label = selected ? t('selectedTopic', { title: selected.title }) : t('chooseTopic')

  useEffect(() => {
    if (!topics.length) return
    function searchShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        !(event.key === '/' || (event.code === 'Slash' && !event.shiftKey))) return
      const graph = shortcutScope.current
      const target = event.target
      const group = graph?.closest('.editor-group-active')
      if (!graph?.getClientRects().length || !(target instanceof HTMLElement) ||
        target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
      if (!graph.contains(target) && !(group && (target === document.body || group.contains(target)))) return
      event.preventDefault()
      setOpen(true)
    }
    document.addEventListener('keydown', searchShortcut)
    return () => document.removeEventListener('keydown', searchShortcut)
  }, [shortcutScope, topics.length])

  const options = useMemo(() => {
    if (!open) return []
    const titles = new Map<string, number>()
    for (const topic of topics) titles.set(topic.title, (titles.get(topic.title) ?? 0) + 1)
    const collator = new Intl.Collator(locale, { numeric: true })
    return topics.map(topic => ({
      topic,
      duplicate: (titles.get(topic.title) ?? 0) > 1,
      search: `${topic.title} ${topic.filePath ?? ''}`.toLocaleLowerCase(locale),
    })).sort((a, b) => Number(b.topic.id === value) - Number(a.topic.id === value) ||
      collator.compare(a.topic.title, b.topic.title) || collator.compare(a.topic.filePath ?? '', b.topic.filePath ?? ''))
  }, [topics, open, locale, value])

  const term = query.trim().toLocaleLowerCase(locale)
  const words = term ? term.split(/\s+/) : []
  const matches = words.length ? options.filter(option => words.every(word => option.search.includes(word))) : options
  const allTopicsLabel = t('allTopics')
  const showAllOption = words.every(word => allTopicsLabel.toLocaleLowerCase(locale).includes(word))

  function setPickerOpen(next: boolean) {
    setOpen(next)
    if (!next) {
      setQuery('')
      setLimit(pageSize)
    }
  }

  function choose(id: string | null) {
    setPickerOpen(false)
    onValueChange(id)
  }

  return (
    <Popover open={open} onOpenChange={setPickerOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size="lg" variant="outline" disabled={!topics.length}
          aria-keyshortcuts="/" aria-label={label} title={label}
          className="h-10 w-full min-w-0 gap-2 @md/graph:ml-auto @md/graph:w-44 @2xl/graph:w-56">
          <ListFilter data-icon="inline-start" />
          <span className="min-w-0 flex-1 truncate text-left">{selected?.title ?? t('chooseTopic')}</span>
          {!selected && <Kbd aria-hidden="true" className="hidden @md/graph:inline-flex">/</Kbd>}
          <ChevronDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} collisionBoundary={shortcutScope.current} collisionPadding={8}
        aria-label={t('chooseTopic')} className="w-[30rem] max-w-(--radix-popover-content-available-width) p-0">
        <Command label={t('chooseTopic')} shouldFilter={false} defaultValue={value ?? allTopicsOption}>
          <CommandInput placeholder={t('searchTopics')} aria-label={t('searchTopics')} value={query}
            onValueChange={text => { setQuery(text); setLimit(pageSize) }} />
          <CommandList className="max-h-[min(28rem,calc(var(--radix-popover-content-available-height)-3rem))]">
            {!showAllOption && !matches.length && <CommandEmpty>{t('noTopicsFound')}</CommandEmpty>}
            <CommandGroup className="[&_[cmdk-item]]:min-h-10 [&_[cmdk-item]]:px-3">
              {showAllOption && <CommandItem value={allTopicsOption} data-checked={!value} aria-current={!value} onSelect={() => choose(null)}>
                <ListFilter aria-hidden="true" />{allTopicsLabel}
              </CommandItem>}
              {matches.slice(0, limit).map(({ topic, duplicate }) => {
                const matchesPath = words.some(word => !topic.title.toLocaleLowerCase(locale).includes(word))
                const detail = duplicate ? topic.filePath || topic.pageId || topic.id : matchesPath ? topic.filePath : undefined
                return <CommandItem key={topic.id} value={topic.id} data-checked={topic.id === value}
                  aria-current={topic.id === value} onSelect={() => choose(topic.id)}>
                  <BookOpen aria-hidden="true" />
                  <span className="flex min-w-0 flex-col">
                    <span className="wrap-anywhere">{topic.title}</span>
                    {detail && <span className="wrap-anywhere text-xs text-muted-foreground">{detail}</span>}
                  </span>
                </CommandItem>
              })}
              {matches.length > limit && <CommandItem value="show-more" onSelect={() => setLimit(count => count + pageSize)}>
                {t('showMore')}
              </CommandItem>}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
