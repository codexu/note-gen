'use client'

import { appDataDir, join } from '@tauri-apps/api/path'
import { watch, type WatchEvent } from '@tauri-apps/plugin-fs'
import { useEffect } from 'react'

import useSettingStore from '@/stores/setting'
import useArticleStore from '@/stores/article'
import emitter, { type Events } from '@/lib/emitter'
import { getSelfHostedSyncRuntime } from '@/lib/self-hosted-sync/runtime'
import { enqueueWatchedStaticAsset } from '@/lib/sync/static-asset-sync-queue'
import {
  capturePluginWorkspaceBindingForWorkspace,
  emitPluginNoteChange,
} from '@/lib/plugins/broker'

function isStructuralEvent(event: WatchEvent) {
  if (event.type === 'any' || event.type === 'other') return true
  if ('create' in event.type || 'remove' in event.type) return true
  return 'modify' in event.type && event.type.modify.kind === 'rename'
}

function getChangedFilePaths(event: WatchEvent, paths: string[]): string[] {
  if (typeof event.type === 'string') return paths
  if ('create' in event.type) {
    return event.type.create.kind === 'folder' ? [] : paths
  }
  if (!('modify' in event.type)) return []
  if (event.type.modify.kind === 'metadata') {
    return ['write-time', 'any', 'other'].includes(event.type.modify.mode) ? paths : []
  }
  if (event.type.modify.kind !== 'rename') return paths

  const mode = event.type.modify.mode
  if (mode === 'from') return []
  if ((mode === 'both' || mode === 'any') && paths.length > 1) {
    return [paths[paths.length - 1]]
  }
  return paths
}

function toWorkspaceRelativeWatchPath(path: string, normalizedRoot: string): string {
  const normalizedPath = path.replace(/\\/g, '/')
  const isWindowsPath = /^[a-zA-Z]:\//.test(normalizedRoot) || normalizedRoot.startsWith('//')
  const comparableRoot = isWindowsPath ? normalizedRoot.toLowerCase() : normalizedRoot
  const comparablePath = isWindowsPath ? normalizedPath.toLowerCase() : normalizedPath

  if (comparablePath.startsWith(`${comparableRoot}/`)) {
    return normalizedPath.slice(normalizedRoot.length + 1)
  }
  return normalizedPath.startsWith('/') || /^[a-zA-Z]:\//.test(normalizedPath)
    ? ''
    : normalizedPath.replace(/^\.?\//, '')
}

export function useWorkspaceFileWatcher() {
  const workspacePath = useSettingStore(state => state.workspacePath)

  useEffect(() => {
    let disposed = false
    let unwatch: (() => void) | undefined

    async function startWatching() {
      const workspaceRoot = workspacePath
        ? workspacePath
        : await join(await appDataDir(), 'article')
      const normalizedRoot = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')

      unwatch = await watch(workspaceRoot, event => {
        if (disposed) return
        if (workspacePath !== useSettingStore.getState().workspacePath) return
        // Reading a snapshot must not mark the note dirty or notify plugins of an edit.
        if (typeof event.type !== 'string' && ('access' in event.type
          || ('modify' in event.type && event.type.modify.kind === 'metadata'
            && event.type.modify.mode === 'access-time'))) return
        void getSelfHostedSyncRuntime().wake('file-watcher')
        const pluginWorkspaceBinding = capturePluginWorkspaceBindingForWorkspace(
          workspacePath,
          Boolean(workspacePath),
        )
        const emitNoteChange = (change: Parameters<typeof emitPluginNoteChange>[0]) => {
          emitPluginNoteChange(change, {
            binding: pluginWorkspaceBinding,
            source: 'file-watcher',
          })
        }

        const relativePaths = event.paths
          .map(path => toWorkspaceRelativeWatchPath(path, normalizedRoot))
          .filter(path => path && !path.split('/').some(part => part.startsWith('.')))

        const changedPaths = getChangedFilePaths(event, relativePaths)
        for (const relativePath of changedPaths) {
          void enqueueWatchedStaticAsset(relativePath)
          // Include text formats other than .md without sending them to the Wiki indexer.
          emitter.emit('editor-disk-change', { path: relativePath, workspaceRoot })
        }

        // Ignore events that only point at hidden or out-of-workspace entries.
        // A truly pathless structural event still falls through to a full reload.
        if (event.paths.length > 0 && relativePaths.length === 0) return
        const notePaths = relativePaths.filter(path => path.toLowerCase().endsWith('.md'))
        const publishChange = (change: Omit<Events['workspace-file-changed'], 'workspaceRoot'>) => {
          emitter.emit('workspace-file-changed', { ...change, workspaceRoot })
        }

        if (!isStructuralEvent(event)) {
          for (const relativePath of relativePaths) {
            useArticleStore.getState().markFileDirty(relativePath)
          }
          for (const path of notePaths) emitNoteChange({ type: 'changed', path })
          // Access/read events must not enqueue another compilation when Wiki
          // reads an original. Only actual data/write-time changes qualify.
          for (const path of changedPaths.filter(path => path.toLowerCase().endsWith('.md'))) {
            publishChange({ kind: 'changed', path })
          }
          return
        }

        if (event.type === 'any' || event.type === 'other') {
          for (const path of notePaths) emitNoteChange({ type: 'changed', path })
          for (const path of notePaths) publishChange({ kind: 'changed', path })
          if (!notePaths.length) publishChange({ kind: 'rescan', path: relativePaths[0] || '' })
        }

        if (typeof event.type !== 'string') {
          if ('create' in event.type && event.type.create.kind === 'file') {
            for (const path of notePaths) emitNoteChange({ type: 'created', path })
            for (const path of notePaths) publishChange({ kind: 'created', path })
          } else if ('create' in event.type) {
            publishChange({ kind: 'rescan', path: relativePaths[0] || '' })
          } else if ('remove' in event.type && event.type.remove.kind === 'file') {
            for (const path of notePaths) emitNoteChange({ type: 'deleted', path })
            for (const path of notePaths) publishChange({ kind: 'deleted', path })
          } else if ('remove' in event.type) {
            for (const path of relativePaths) publishChange({ kind: 'deleted', path })
            if (!relativePaths.length) publishChange({ kind: 'rescan', path: '' })
          } else if ('modify' in event.type && event.type.modify.kind === 'rename') {
            const mode = event.type.modify.mode
            if ((mode === 'both' || mode === 'any') && relativePaths.length >= 2) {
              const oldPath = relativePaths[0]
              const newPath = relativePaths[relativePaths.length - 1]
              publishChange({ kind: 'moved', path: newPath, previousPath: oldPath })
              if (oldPath.toLowerCase().endsWith('.md') && newPath.toLowerCase().endsWith('.md')) {
                emitNoteChange({ type: 'moved', path: newPath, previousPath: oldPath })
              }
            } else {
              const destination = event.paths.length
                ? toWorkspaceRelativeWatchPath(event.paths[event.paths.length - 1], normalizedRoot) : ''
              if (mode !== 'from' && notePaths.includes(destination)) {
                // Atomic saves can rename a hidden temporary file over a note.
                // The hidden path was filtered out, but the destination is an
                // exact content change and should keep the normal debounce.
                publishChange({ kind: 'changed', path: destination })
              } else {
                publishChange({ kind: 'rescan', path: relativePaths[0] || '' })
              }
            }
          }
        }

        const state = useArticleStore.getState()
        const pendingRenames = Object.entries(state.pendingFileTreeRenames)
        const treePaths = relativePaths.filter(path => !pendingRenames.some(([source, target]) => (
          path === source || path.startsWith(`${source}/`)
          || path === target || path.startsWith(`${target}/`)
        )))
        // The rename transaction owns these rows until it commits locally.
        // Keep unrelated structural changes from the same watcher batch visible.
        if (relativePaths.length > 0 && treePaths.length === 0) return
        // A rename can arrive as a pair or as two unrelated events. Only a
        // reported pair is reliable enough to follow an open document.
        if (typeof event.type !== 'string') {
          const rename = 'modify' in event.type && event.type.modify.kind === 'rename' ? event.type.modify : null
          const paired = rename && (rename.mode === 'both' || rename.mode === 'any') && treePaths.length === 2
          if ('remove' in event.type || rename?.mode === 'from' || paired || rename?.mode === 'any') {
            const active = state.activeFilePath
            const source = (paired ? treePaths.slice(0, 1) : treePaths)
              .find(path => active === path || active.startsWith(path + '/'))
            if (source) {
              emitter.emit('editor-disk-change', {
                path: active, workspaceRoot,
                movedTo: paired ? treePaths[1] + active.slice(source.length) : undefined,
              })
            }
          }
        }
        if (typeof event.type !== 'string' && 'create' in event.type && event.type.create.kind === 'file') {
          const updated = treePaths.length > 0 && treePaths
            .map(path => state.reconcileLocalFile(path, true))
            .every(Boolean)
          if (updated) return
        }

        if (typeof event.type !== 'string' && 'remove' in event.type && event.type.remove.kind === 'file') {
          const updated = treePaths.length > 0 && treePaths
            .map(path => state.reconcileLocalFile(path, false))
            .every(Boolean)
          if (updated) return
        }

        if (
          typeof event.type !== 'string'
          && 'modify' in event.type
          && event.type.modify.kind === 'rename'
        ) {
          const mode = event.type.modify.mode
          if ((mode === 'both' || mode === 'any') && treePaths.length >= 2) {
            const oldPath = treePaths[0]
            const newPath = treePaths[treePaths.length - 1]
            state.reconcileLocalFile(oldPath, false)
            state.reconcileLocalFile(newPath, true)
          }

          // Windows reports rename operations as separate `from`/`to` events, while
          // other platforms may provide both paths together. The event itself does
          // not reliably identify whether the moved entry is a file or directory,
          // so the optimistic reconciliation above is only immediate feedback. Let
          // the directory scan below make the file tree match the filesystem.
        }

        const parentPaths = new Set(treePaths.map(path => {
          const parts = path.split('/')
          parts.pop()
          return parts.join('/')
        }))

        if (parentPaths.has('') || parentPaths.size === 0) {
          void useArticleStore.getState().loadFileTree({ skipRemoteSync: true })
          return
        }

        for (const parentPath of parentPaths) {
          void useArticleStore.getState().loadCollapsibleFiles(parentPath, {
            force: true,
            skipRemoteSync: true,
          })
        }
      }, {
        recursive: true,
        delayMs: 300,
      })
      if (disposed) unwatch()
    }

    void startWatching().catch(error => {
      console.warn('Workspace file watcher unavailable:', error)
    })

    return () => {
      disposed = true
      unwatch?.()
    }
  }, [workspacePath])
}
