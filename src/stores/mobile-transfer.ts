import { create } from 'zustand'
import { v4 as uuid } from 'uuid'

export interface IncomingItem {
  id?: string
  name?: string | null
  path?: string
  text?: string
}

export interface Selection {
  files: IncomingItem[]
  skipped: number
}

export interface ImportBatch extends Selection {
  key: string
  external: boolean
  directory?: string
  workspace?: string
}

export interface ShareSource {
  baseName: string
  markdown: string
  sourcePath?: string
  kind?: 'record'
}

interface Transfers {
  queue: ImportBatch[]
  source?: ShareSource
  picking: boolean
}

export const useMobileTransfer = create<Transfers>(() => ({ queue: [], picking: false }))

export function enqueueImport(selection: Selection, external: boolean, target?: { directory: string; workspace: string }) {
  useMobileTransfer.setState(({ queue }) => {
    const ids = new Set(queue.flatMap(batch => batch.files.map(file => file.id)))
    const files = selection.files.filter(file => !file.id || !ids.has(file.id))
    if (!files.length && !selection.skipped) return {}
    return { queue: [...queue, { ...target, ...selection, files, external, key: uuid() }] }
  })
}

export function shareDocument(source: ShareSource) {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  useMobileTransfer.setState({ source })
}
