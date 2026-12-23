'use client'

import { useEffect, type RefObject } from 'react'
import { Extension, type Editor } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import useSettingStore from '@/stores/setting'

// Let ProseMirror own attributes inside the editable DOM so focus changes
// never generate a DOM mutation that looks like a document edit.
export const WritingFocus = Extension.create({
  name: 'writingFocus',
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        decorations(state) {
          if (!useSettingStore.getState().writingFocusMode || !state.selection.empty) return null
          const { $head } = state.selection
          if (!$head.depth) return null
          return DecorationSet.create(state.doc, [
            Decoration.node($head.before(1), $head.after(1), { 'data-current-block': '' }),
          ])
        },
      },
    })]
  },
})

export function useWritingModes(editor: Editor | null, viewport: RefObject<HTMLDivElement | null>, enabled: boolean, mobile = false) {
  const focus = useSettingStore(state => state.writingFocusMode)
  const typewriter = useSettingStore(state => state.typewriterMode)
  useEffect(() => {
    const scroller = viewport.current
    if (!enabled || !scroller || !editor || editor.isDestroyed || (!typewriter && !focus)) return
    const view = editor.view
    const root = view.dom
    let frame = 0
    const resize = () => scroller.style.setProperty('--writing-inset', `${Math.round(scroller.clientHeight / 2)}px`)
    const observer = typewriter ? new ResizeObserver(resize) : null
    if (typewriter) {
      resize()
      observer?.observe(scroller)
    }
    const clear = () => {
      scroller.removeAttribute('data-dim-blocks')
    }
    const refresh = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (view.isDestroyed || !view.hasFocus() || !view.state.selection.empty) return clear()
        if (view.composing) return
        const { $head } = view.state.selection
        scroller.toggleAttribute('data-dim-blocks', focus && $head.depth > 0)
        // Mobile has one scroll owner for the IME, typewriter centering and
        // native selection handles. This effect still owns the writing inset.
        if (!typewriter || mobile) return
        const caret = view.coordsAtPos($head.pos)
        const bounds = scroller.getBoundingClientRect()
        const bottom = Math.min(bounds.bottom, window.visualViewport
          ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight)
        const delta = (caret.top + caret.bottom - bounds.top - bottom) / 2
        if (Math.abs(delta) > 2) scroller.scrollTop += delta
      })
    }
    editor.on('focus', refresh)
    editor.on('update', refresh)
    editor.on('selectionUpdate', refresh)
    editor.on('blur', clear)
    root.addEventListener('compositionend', refresh)
    refresh()
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      scroller.style.removeProperty('--writing-inset')
      clear()
      root.removeEventListener('compositionend', refresh)
      editor.off('focus', refresh)
      editor.off('update', refresh)
      editor.off('selectionUpdate', refresh)
      editor.off('blur', clear)
    }
  }, [editor, enabled, focus, mobile, typewriter, viewport])
}
