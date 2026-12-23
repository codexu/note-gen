'use client'

import { flushSync } from 'react-dom'
import { SearchDialog } from '@/components/search-dialog'
import { usePathname, useSearchParams } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { useTranslations } from 'next-intl'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { hasMobileOverlay } from '@/hooks/use-mobile-back'
import { mobileHaptic } from '@/lib/mobile-haptics'
import { resultIdentity, startMobileSearch, useMobileSearch } from '@/stores/mobile-search'
import useSettingStore from '@/stores/setting'
import useChatStore from '@/stores/chat'
import useArticleStore from '@/stores/article'

const entries = ['/mobile/chat', '/mobile/record', '/mobile/writing', '/mobile/canvas']

export function MobileGlobalSearchField({ onOpen }: { onOpen: () => void }) {
  const t = useTranslations('search.mobile')
  const pathname = usePathname()

  function openSearch(query = '') {
    mobileHaptic('selection')
    // WKWebView needs the first focus inside the originating tap.
    flushSync(() => {
      onOpen()
      startMobileSearch(pathname, query)
    })
    document.querySelector<HTMLInputElement>('.mobile-global-search [data-workspace-search]')?.focus({ preventScroll: true })
  }

  return (
    <div className="mobile-search-field relative min-w-0 flex-1">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        placeholder={t('title')}
        aria-label={t('title')}
        aria-haspopup="dialog"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        enterKeyHint="search"
        onClick={event => openSearch(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) openSearch(event.currentTarget.value)
        }}
        onChange={event => {
          // Keyboard users can tab into the field and type or paste directly.
          if (!(event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing)) {
            openSearch(event.currentTarget.value)
          }
        }}
        onCompositionEnd={event => {
          if (event.currentTarget.value) openSearch(event.currentTarget.value)
        }}
        className="h-11 rounded-xl border-transparent bg-muted pl-9 shadow-none"
      />
    </div>
  )
}

export function MobileGlobalSearch() {
  const pathname = usePathname()
  const params = useSearchParams()
  const session = useMobileSearch(state => state.session)
  const destination = useMobileSearch(state => state.destination)
  const workspace = useSettingStore(state => state.workspacePath)
  const file = useArticleStore(state => state.activeFilePath)
  const conversation = useChatStore(state => state.currentConversationId)
  const previous = useRef(pathname)
  const identity = pathname === '/mobile/writing' ? resultIdentity('article', file)
    : pathname === '/mobile/chat' ? resultIdentity('conversation', conversation)
    : pathname === '/mobile/record/detail' ? resultIdentity('record', params.get('id'))
    : pathname === '/mobile/canvas/editor' ? resultIdentity('canvas', params.get('id')) : null

  useEffect(() => {
    const moved = pathname !== previous.current
    previous.current = pathname
    // Changing tabs or opening settings suspends the result. Discard the
    // return link only when another item replaces it in that same tab.
    const closingNote = pathname === '/mobile/writing' && !file
    const leftResult = destination?.route === pathname && destination.identity !== identity && !closingNote
    if (destination && (destination.session.workspace !== workspace || leftResult)) {
      useMobileSearch.setState({ destination: null })
    }
    if (session && (session.workspace !== workspace || (moved && session.origin !== pathname))) {
      useMobileSearch.setState({ session: null })
    }
  }, [destination, identity, session, pathname, workspace, file])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.isComposing || event.repeat || !(event.metaKey || event.ctrlKey)
        || event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey
        || !entries.includes(pathname) || hasMobileOverlay() || event.defaultPrevented) return
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      startMobileSearch(pathname)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [pathname])

  if (!session || session.workspace !== workspace || session.origin !== pathname) return null
  return <SearchDialog open mobile onOpenChange={open => {
    if (!open) useMobileSearch.setState({ session: null })
  }} />
}
