'use client'

import { useLayoutEffect, useRef } from 'react'

export function useRenameFocus(editing: boolean | undefined, folder: boolean, start: () => void) {
  const inputRef = useRef<HTMLInputElement>(null)
  const menuOpen = useRef(false)
  const pending = useRef(false)

  useLayoutEffect(() => {
    const input = inputRef.current
    if (!editing || !input) return
    input.focus()
    const dot = input.value.lastIndexOf('.')
    input.setSelectionRange(0, !folder && dot > 0 ? dot : input.value.length)
  }, [editing, folder])

  function requestRename() {
    if (menuOpen.current) pending.current = true
    else start()
  }

  function onOpenChange(open: boolean) {
    menuOpen.current = open
  }

  function onCloseAutoFocus(event: Event) {
    if (!pending.current) return
    event.preventDefault()
    pending.current = false
    start()
  }

  return { inputRef, requestRename, onOpenChange, onCloseAutoFocus }
}
