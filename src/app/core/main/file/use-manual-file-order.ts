import { useMemo, useState } from 'react'
import type { DragEvent } from 'react'

import type { DirTree } from '@/stores/article'
import { getCurrentFolder } from '@/lib/path'
import { isSkillsFolder } from '@/lib/skills/utils'
import { isWikiRootFolder } from '@/lib/wiki/path'
import { getFileManagerDragPaths, hasFileManagerDragData } from './file-dnd'
import type { FileSelectionEntry } from './file-selection'
import { applyManualOrder, manualDropEdge, moveSibling, parseManualOrder } from './manual-order'

function fixed(item: DirTree, path: string) {
  return item.isDirectory && (isWikiRootFolder(path) || isSkillsFolder(item.name))
}

export function useManualFileOrder(
  tree: DirTree[],
  entries: Map<string, FileSelectionEntry>,
  workspace: string,
  enabled: boolean,
  onSaveError: () => void,
) {
  const key = `fileTreeOrder:${workspace}`
  const [saved, setSaved] = useState<{ key: string, order: Map<string, string[]> }>()
  const [hint, setHint] = useState('')
  const order = useMemo(() => {
    if (!enabled) return null
    if (saved?.key === key) return saved.order
    try {
      return parseManualOrder(localStorage.getItem(key))
    } catch {
      return new Map<string, string[]>()
    }
  }, [enabled, key, saved])
  const items = useMemo(() => order ? applyManualOrder(tree, order, fixed) : tree, [tree, order])

  function handleDrag(event: DragEvent<HTMLDivElement>) {
    if (!order || !hasFileManagerDragData(event.dataTransfer)) return
    const paths = getFileManagerDragPaths(event.dataTransfer)
    if (paths.length !== 1 || !(event.target instanceof Element)) return
    const row = event.target.closest<HTMLElement>('[data-file-manager-item-path]')
    const source = entries.get(paths[0])
    const target = entries.get(row?.dataset.fileManagerItemPath ?? '')
    if (!row || !source || !target || fixed(source.item, source.path) || fixed(target.item, target.path)) return
    const { top, height } = row.getBoundingClientRect()
    const edge = manualDropEdge(source, target, (event.clientY - top) / height)
    if (!edge) return

    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (event.type !== 'drop') {
      setHint(edge + ':' + target.path)
      return
    }
    event.stopPropagation()
    const directory = target.path.split('/').slice(0, -1).join('/')
    const siblings = directory ? getCurrentFolder(directory, items)?.children : items
    if (!siblings) return
    const names = siblings.map(item => item.name).filter(Boolean)
    const moved = moveSibling(names, source.name, target.name, edge)
    if (!moved) return
    const next = new Map(order).set(directory, moved)
    try {
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(next)))
      setSaved({ key, order: next })
    } catch {
      onSaveError()
    }
  }

  return { items, hint, handleDrag, clearHint: () => setHint('') }
}
