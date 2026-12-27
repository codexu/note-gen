'use client'

import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { ChevronDown, ChevronRight, Search } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import baseConfig, { type SettingNavigationGroup } from '@/app/core/setting/config'
import type { BuiltinSettingSection } from '@/stores/settings-dialog'
import { MobileSearchField } from '@/app/mobile/components/mobile-search-field'
import { scrollListToTop } from '../../components/mobile-navigation'
import { useIsNarrowViewport } from '@/hooks/use-mobile'
import { mobileHaptic } from '@/lib/mobile-haptics'

const sections: { group: SettingNavigationGroup; pages: BuiltinSettingSection[] }[] = [
  { group: 'basic', pages: ['general', 'editor', 'record', 'canvas', 'imageMethod', 'audio'] },
  { group: 'data', pages: ['sync', 'file', 'imageHosting'] },
  { group: 'ai', pages: ['ai', 'imageGeneration', 'webSearch', 'rag', 'memories', 'prompt'] },
  { group: 'extensions', pages: ['template', 'skills', 'mcp'] },
]
const frequentPages: ReadonlySet<string> = new Set<BuiltinSettingSection>(['general', 'editor', 'record', 'audio', 'sync', 'file', 'ai'])

// Shared translation namespaces also contain desktop-only controls.
const searchPaths: Partial<Record<BuiltinSettingSection, string[]>> = {
  general: [
    'general.interface.appearance.title', 'general.interface.theme', 'general.interface.language',
    'general.interface.fontFamily', 'general.interface.customTheme', 'general.interface.customCss',
    'general.interface.reading.title', 'general.interface.editorTextScale', 'general.interface.chatTextSize',
    'general.interface.fileManagerTextSize', 'general.interface.recordTextSize',
    'dev.title', 'dev.proxyTitle', 'dev.developerModeTitle', 'dev.performanceInfoTitle',
    'dev.dangerZoneTitle', 'dev.clearDataTitle', 'dev.clearFileTitle',
  ],
  editor: [
    'defaultModels.title', 'defaultModels.followPrimary', 'editor.reading.title', 'editor.layout.lineHeight',
    'editor.editing', 'editor.mode', 'editor.typewriterMode', 'editor.writingFocusMode',
    'editor.sourceLineNumbers', 'editor.sourceWrap', 'editor.showUndoRedo', 'editor.mobileToolbar',
    'editor.tools', 'editor.showSelectionToolbar', 'editor.enableSlashCommand', 'editor.showImageToolbar',
    'editor.showTableToolbar', 'editor.display', 'editor.outlineEnable', 'editor.stats',
  ],
  record: ['defaultModels.title', 'record.model.markDesc', 'record.save'],
  canvas: [
    'canvas.display.title', 'canvas.display.showGrid', 'canvas.display.snapToGrid', 'canvas.display.gridStyle',
    'canvas.display.gridGap', 'canvas.display.defaultZoom', 'canvas.interaction.title',
    'canvas.interaction.afterInsert', 'canvas.manager.title', 'canvas.manager.sort',
  ],
}

const icons = new Map(baseConfig.flatMap(item => 'anchor' in item ? [[item.anchor, item.icon] as const] : []))
type SettingsMode = 'profile' | 'index' | 'sidebar'
const queries = new Map<SettingsMode, string>()
const expandedModes = new Set<SettingsMode>()

function collectSearchTerms(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []
  return Object.values(value).flatMap(collectSearchTerms)
}

export function SettingTab({
  searchHost,
  restoreSheetOnNavigate = false,
  onNavigate,
  current,
  fromIndex = false,
}: {
  searchHost?: HTMLElement | null
  restoreSheetOnNavigate?: boolean
  onNavigate?: () => void
  current?: string
  fromIndex?: boolean
}) {
  const router = useRouter()
  const t = useTranslations('settings')
  const narrow = useIsNarrowViewport()
  const mode = current ? 'sidebar' : fromIndex ? 'index' : 'profile'
  const [query, setQuery] = useState(() => queries.get(mode) ?? '')
  const [showMore, setShowMore] = useState(() =>
    expandedModes.has(mode) || Boolean(current && !frequentPages.has(current))
  )
  const nav = useRef<HTMLElement>(null)
  const search = query.trim().toLocaleLowerCase()
  const searching = search.length > 0
  const index = useMemo(() => sections.map(({ group, pages }) => ({
    group,
    items: pages.map(anchor => {
      const title = t(anchor === 'ai' ? 'ai.menuTitle' : `${anchor}.title`)
      if (!searching) return { anchor, title, text: '' }
      const paths = searchPaths[anchor] ?? [anchor]
      const terms = [title, anchor, t(`navigationGroups.${group}`), ...paths.flatMap(path => collectSearchTerms(t.raw(path)))]
      if (anchor === 'canvas' && !narrow) terms.push(...collectSearchTerms(t.raw('canvas.display.minimap')))
      return { anchor, title, text: terms.join(' ').toLocaleLowerCase() }
    }),
  })), [narrow, searching, t])
  const words = search.split(/\s+/)
  const allItems = index.flatMap(({ items }) => items)
  const exact = allItems.find(item => item.anchor.toLowerCase() === search)
  const groups = index.map(({ group, items }) => ({
    group,
    items: items.filter(item => {
      if (!searching) return frequentPages.has(item.anchor)
      return exact ? item === exact : words.every(word => item.text.includes(word))
    }),
  })).filter(group => group.items.length)
  const moreItems = allItems.filter(item => !frequentPages.has(item.anchor))

  useLayoutEffect(() => {
    if (!current || !nav.current) return
    const selected = nav.current.querySelector<HTMLElement>('[aria-current="page"]')
    const pane = nav.current.parentElement
    if (!selected || !pane) return
    const rect = selected.getBoundingClientRect()
    const bounds = pane.getBoundingClientRect()
    if (rect.bottom > bounds.bottom || rect.top < bounds.top + 8) {
      pane.scrollTop += rect.top - bounds.top - pane.clientHeight / 2
    }
  }, [current, searching])

  function changeExpanded(open: boolean) {
    if (open) expandedModes.add(mode)
    else expandedModes.delete(mode)
    setShowMore(open)
  }

  function navigate(anchor: BuiltinSettingSection) {
    if (current && !frequentPages.has(anchor)) changeExpanded(true)
    if (anchor === current) {
      scrollListToTop(document.querySelector('.mobile-settings-detail'))
      return
    }
    if (restoreSheetOnNavigate) window.sessionStorage.setItem('mobile-me-restore-open', 'true')
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    mobileHaptic('selection')
    onNavigate?.()
    router.replace(`/mobile/setting/pages/${anchor}${fromIndex ? '?from=index' : ''}`, { scroll: false })
  }

  function renderLink({ title, anchor }: { title: string; anchor: BuiltinSettingSection }) {
    return (
      <button key={anchor} type="button" data-setting-target={anchor}
        aria-current={current === anchor ? 'page' : undefined}
        className="mobile-settings-link" onClick={() => navigate(anchor)}>
        {current && <span aria-hidden className="shrink-0 text-muted-foreground">{icons.get(anchor)}</span>}
        <span className="min-w-0 flex-1 wrap-anywhere">{title}</span>
        {!current && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />}
      </button>
    )
  }

  const searchField = (
    <MobileSearchField
      value={query}
      onChange={value => {
        const root = nav.current
        const pane = root?.closest<HTMLElement>('#mobile-me, .mobile-settings-detail, aside')
        if (root && pane) {
          const offset = root.getBoundingClientRect().top - pane.getBoundingClientRect().top
          if (offset < 0 || (searchHost && value.trim())) pane.scrollTop += offset - 8
        }
        queries.set(mode, value)
        setQuery(value)
      }}
      placeholder={t('searchPlaceholder')}
    />
  )

  return (
    <nav ref={nav} className="mobile-settings-nav" aria-label={t('title')}>
      {searchHost ? createPortal(searchField, searchHost) : searchField}
      {groups.map(({ group, items }) => (
        <section key={group}>
          <h2 className="mb-1.5 px-3 text-sm font-medium text-muted-foreground">{t(`navigationGroups.${group}`)}</h2>
          <div className="mobile-settings-group">
            {items.map(renderLink)}
          </div>
        </section>
      ))}
      {!searching && (
        <section className="mobile-settings-group">
          <button type="button" className="mobile-settings-link" aria-expanded={showMore}
            onClick={() => {
              mobileHaptic('selection')
              changeExpanded(!showMore)
            }}>
            <span className="min-w-0 flex-1">{t('mobile.moreSettings')}</span>
            <ChevronDown aria-hidden className={`size-4 shrink-0 text-muted-foreground/60 ${showMore ? 'rotate-180' : ''}`} />
          </button>
          {showMore && moreItems.map(renderLink)}
        </section>
      )}
      {!groups.length && (
        <div role="status" className="flex min-h-40 flex-col items-center justify-center gap-3 p-4 text-muted-foreground">
          <Search aria-hidden />
          <p className="text-sm">{t('noSearchResults')}</p>
        </div>
      )}
    </nav>
  )
}
