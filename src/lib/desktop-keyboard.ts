import useShortcutStore from '@/stores/shortcut'

export function composingKey(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229
}

export function desktopShortcutBlocked(event?: KeyboardEvent) {
  if (event && (event.defaultPrevented || composingKey(event))) return true
  if (useShortcutStore.getState().recordingShortcut) return true
  return !!document.querySelector(
    '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"]), ' +
    '[role="menu"]:not([data-state="closed"]), [data-slot="select-content"][data-state="open"]'
  )
}
