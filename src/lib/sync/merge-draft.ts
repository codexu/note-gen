import { useSyncExternalStore } from 'react'

// Keep unfinished conflict text in this app session only. Refreshes, modal
// unmounts and failed resolutions must not erase it or apply it to new inputs.
type Draft = { local: string; remote: string; text: string }
const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function updateMergeDraft(key: string, draft?: Draft) {
  if (!key) return
  if (draft) drafts.set(key, draft)
  else drafts.delete(key)
  listeners.forEach(listener => listener())
}

export function readMergeDraft(key: string) {
  return drafts.get(key)
}

export function useMergeDraft(key: string, local: string, remote: string, suggestion?: string) {
  const draft = useSyncExternalStore(subscribe, () => readMergeDraft(key), () => undefined)
  const changed = !!draft && (draft.local !== local || draft.remote !== remote)
  return {
    text: draft?.text ?? suggestion ?? local,
    changed,
    edit: (text: string) => updateMergeDraft(key, { local, remote, text }),
  }
}
