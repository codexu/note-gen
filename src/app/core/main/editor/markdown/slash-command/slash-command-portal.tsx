'use client'

import {
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
  useRef,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { type Range } from '@tiptap/core'
import { Editor } from '@tiptap/react'
import { exitSuggestion } from '@tiptap/suggestion'
import { useTranslations } from 'next-intl'
import { SendHorizontal } from 'lucide-react'
import { SlashMenu, SlashMenuRef } from './slash-menu'
import type { SlashCommandItem } from './suggestion'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

interface MenuState {
  session: number
  visible: boolean
  editor: Editor | null
  range: Range | null
  clientRect: DOMRect | null
  query: string
  onSelectItem?: (item: SlashCommandItem) => void
}

interface CustomPromptState {
  visible: boolean
  position: { top: number; left: number } | null
  value: string
}

// Menu dimensions
const MENU_MAX_HEIGHT = 368
const MENU_WIDTH = 416 // 26rem = 416px
const MARGIN = 8

function calculateMenuPosition(clientRect: DOMRect, limit = MENU_MAX_HEIGHT) {
  const viewport = window.visualViewport
  const start = (viewport?.offsetTop ?? 0) + MARGIN
  const end = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - MARGIN
  const width = Math.min(MENU_WIDTH, window.innerWidth - MARGIN * 2)
  const left = Math.max(MARGIN, Math.min(clientRect.left, window.innerWidth - width - MARGIN))
  const below = end - clientRect.bottom - MARGIN
  const above = clientRect.top - MARGIN - start
  const flip = below < limit && above > below
  const maxHeight = Math.max(0, Math.min(limit, flip ? above : below))
  const top = flip ? clientRect.top - maxHeight - MARGIN : clientRect.bottom + MARGIN
  return { top, left, maxHeight, bottom: flip ? window.innerHeight - clientRect.top + MARGIN : undefined }
}

export const SlashCommandPortal = ({ editor }: { editor: Editor }) => {
  const t = useTranslations('editor.slashCommand.customPrompt')
  const [state, setState] = useState<MenuState>({
    session: 0,
    visible: false,
    editor: null,
    range: null,
    clientRect: null,
    query: '',
  })
  const [customPrompt, setCustomPrompt] = useState<CustomPromptState>({
    visible: false,
    position: null,
    value: '',
  })
  const menuRef = useRef<SlashMenuRef>(null)
  const menuSessionRef = useRef(0)
  const menuContainerRef = useRef<HTMLDivElement>(null)
  const customPromptRef = useRef<HTMLFormElement>(null)
  const customPromptInputRef = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState<ReturnType<typeof calculateMenuPosition> | null>(null)

  const hideMenu = useCallback(() => {
    menuSessionRef.current += 1
    setState((prev) => ({ ...prev, visible: false }))
    setPosition(null)
  }, [])

  const hideCustomPrompt = useCallback(() => {
    setCustomPrompt({
      visible: false,
      position: null,
      value: '',
    })
  }, [])

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => { hideMenu(); hideCustomPrompt() })
    const closeOwnedMenus = () => { hideMenu(); hideCustomPrompt() }
    editor.on('destroy', closeOwnedMenus)
    editor.on('unmount', closeOwnedMenus)
    return () => {
      cancelAnimationFrame(frame)
      menuSessionRef.current += 1
      editor.off('destroy', closeOwnedMenus)
      editor.off('unmount', closeOwnedMenus)
    }
  }, [editor, hideCustomPrompt, hideMenu])

  useLayoutEffect(() => {
    const showHandler = (e: Event) => {
      const event = e as CustomEvent<{
        editor: Editor
        range: Range
        clientRect: DOMRect
        query: string
        onSelectItem?: (item: SlashCommandItem) => void
      }>
      if (event.detail.editor !== editor || editor.isDestroyed) return
      menuSessionRef.current += 1
      const newPosition = calculateMenuPosition(event.detail.clientRect)
      setPosition(newPosition)
      setState({
        session: menuSessionRef.current,
        visible: true,
        editor: event.detail.editor,
        range: event.detail.range,
        clientRect: event.detail.clientRect,
        query: event.detail.query,
        onSelectItem: event.detail.onSelectItem,
      })
    }

    const updateHandler = (e: Event) => {
      const event = e as CustomEvent<{
        editor: Editor
        range: Range
        clientRect: DOMRect
        query: string
      }>
      if (event.detail.editor !== editor || editor.isDestroyed) return
      setPosition(calculateMenuPosition(event.detail.clientRect))
      setState((prev) => ({
        ...prev,
        editor: event.detail.editor,
        range: event.detail.range,
        clientRect: event.detail.clientRect,
        query: event.detail.query,
        onSelectItem: undefined,
      }))
    }

    const hideHandler = (event: Event) => {
      const owner = (event as CustomEvent<{ editor?: Editor }>).detail?.editor
      if (owner && owner !== editor) return
      hideMenu()
    }

    const showCustomPromptHandler = (e: Event) => {
      const event = e as CustomEvent<{
        clientRect: DOMRect
      }>
      setCustomPrompt({
        visible: true,
        position: calculateMenuPosition(event.detail.clientRect, 60),
        value: '',
      })
      hideMenu()
    }

    document.addEventListener('slash-command-show', showHandler)
    document.addEventListener('slash-command-update', updateHandler)
    document.addEventListener('slash-command-hide', hideHandler)
    document.addEventListener('tiptap-ai-custom-instruction-open', showCustomPromptHandler)

    return () => {
      document.removeEventListener('slash-command-show', showHandler)
      document.removeEventListener('slash-command-update', updateHandler)
      document.removeEventListener('slash-command-hide', hideHandler)
      document.removeEventListener('tiptap-ai-custom-instruction-open', showCustomPromptHandler)
    }
  }, [editor, hideMenu])

  useEffect(() => {
    if (!customPrompt.visible) {
      return
    }

    const animationFrame = requestAnimationFrame(() => {
      customPromptInputRef.current?.focus()
    })

    return () => cancelAnimationFrame(animationFrame)
  }, [customPrompt.visible])

  useEffect(() => {
    if (!customPrompt.visible) {
      return
    }

    const handlePointerDown = (event: MouseEvent) => {
      if (customPromptRef.current?.contains(event.target as Node)) {
        return
      }
      hideCustomPrompt()
    }

    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [customPrompt.visible, hideCustomPrompt])

  useLayoutEffect(() => {
    if (!state.visible || editor.isDestroyed || !state.clientRect) return
    const scroll = editor.view.dom.closest('.editor-scroll-container')
    const rect = state.clientRect
    const originalScroll = scroll?.scrollTop ?? 0
    const place = () => {
      if (editor.isDestroyed) return
      const offset = originalScroll - (scroll?.scrollTop ?? 0)
      const anchor = new DOMRect(rect.left, rect.top + offset, rect.width, rect.height)
      const bounds = scroll?.getBoundingClientRect()
      if (bounds && (anchor.bottom < bounds.top || anchor.top > bounds.bottom)) {
        if (!state.onSelectItem) exitSuggestion(editor.view)
        hideMenu()
        return
      }
      setPosition(calculateMenuPosition(anchor))
    }
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    scroll?.addEventListener('scroll', place, { passive: true })
    return () => {
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
      scroll?.removeEventListener('scroll', place)
    }
  }, [editor, hideMenu, state.clientRect, state.onSelectItem, state.visible])

  useLayoutEffect(() => {
    if (!state.visible || state.editor !== editor || editor.isDestroyed) {
      return
    }

    const session = state.session
    const root = editor.view.dom
    const owner = root.ownerDocument
    const handleKeyDown = (event: KeyboardEvent) => {
      if (session !== menuSessionRef.current || editor.isDestroyed || event.defaultPrevented) return
      const target = event.target
      if (!(target instanceof Element)) return
      const inMenu = menuContainerRef.current?.contains(target)
      const inText = target === root || (target.closest('[contenteditable]') === root && !target.closest('input, textarea'))
      if (!inMenu && !inText) return
      if (event.isComposing || (inText && editor.view.composing)) return
      if (event.keyCode === 229 && !event.key.startsWith('Arrow')) return

      // The editor keeps focus while typing "/". Consume navigation before
      // ProseMirror's keymaps or the browser can move its selection.
      if (event.key === 'Escape' && menuRef.current?.onKeyDown({ event })) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!state.onSelectItem) exitSuggestion(editor.view)
        else editor.view.focus()
        hideMenu()
        return
      }
      if (menuRef.current?.onKeyDown({ event })) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (session !== menuSessionRef.current || editor.isDestroyed) return
      if (!menuContainerRef.current?.contains(event.target as Node)) {
        if (!state.onSelectItem) exitSuggestion(editor.view)
        hideMenu()
      }
    }

    owner.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('mousedown', handlePointerDown)
    return () => {
      owner.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('mousedown', handlePointerDown)
    }
  }, [editor, hideMenu, state.editor, state.onSelectItem, state.session, state.visible])

  const handleCustomPromptSubmit = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const instruction = customPrompt.value.trim()
    if (!instruction) {
      return
    }

    document.dispatchEvent(new CustomEvent('tiptap-ai-generate', {
      detail: {
        action: 'custom',
        instruction,
      },
    }))
    hideCustomPrompt()
  }, [customPrompt.value, hideCustomPrompt])

  const handleCustomPromptKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      hideCustomPrompt()
    }
  }, [hideCustomPrompt])

  const slashMenuContext = state.visible && state.editor === editor && !editor.isDestroyed && state.editor && state.range && state.clientRect && position
    ? {
        editor: state.editor,
        range: state.range,
        clientRect: state.clientRect,
        position,
      }
    : null
  const customPromptPosition = customPrompt.visible ? customPrompt.position : null

  if (!slashMenuContext && !customPromptPosition) return null

  return (
    <>
      {slashMenuContext && (
        <div
          ref={menuContainerRef}
          style={{
            position: 'fixed',
            top: slashMenuContext.position.bottom === undefined ? slashMenuContext.position.top : undefined,
            bottom: slashMenuContext.position.bottom,
            maxHeight: slashMenuContext.position.maxHeight,
            left: slashMenuContext.position.left,
            zIndex: 9999,
          }}
        >
          <SlashMenu
            key={state.session}
            ref={menuRef}
            editor={slashMenuContext.editor}
            range={slashMenuContext.range}
            clientRect={slashMenuContext.clientRect}
            query={state.query}
            onSelectItem={state.onSelectItem
              ? (item) => {
                  state.onSelectItem?.(item)
                  hideMenu()
                }
              : undefined}
          />
        </div>
      )}
      {customPromptPosition && (
        <div
          style={{
            position: 'fixed',
            top: customPromptPosition.top,
            left: customPromptPosition.left,
            zIndex: 9999,
          }}
        >
          <form
            ref={customPromptRef}
            className="flex w-[min(26rem,calc(100vw-1rem))] items-center gap-2 editor-panel p-2"
            onSubmit={handleCustomPromptSubmit}
          >
            <Input
              ref={customPromptInputRef}
              aria-label={t('ariaLabel')}
              className="h-8"
              placeholder={t('placeholder')}
              value={customPrompt.value}
              onChange={(event) => setCustomPrompt((prev) => ({ ...prev, value: event.target.value }))}
              onKeyDown={handleCustomPromptKeyDown}
            />
            <Button
              type="submit"
              size="sm"
              disabled={!customPrompt.value.trim()}
            >
              <SendHorizontal data-icon="inline-start" />
              {t('submit')}
            </Button>
          </form>
        </div>
      )}
    </>
  )
}

SlashCommandPortal.displayName = 'SlashCommandPortal'

export default SlashCommandPortal
