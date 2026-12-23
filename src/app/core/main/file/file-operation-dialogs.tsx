'use client'

import { mkdir, readDir } from '@tauri-apps/plugin-fs'
import { Check, Folder, FolderPlus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  ResponsiveDialog as Dialog, ResponsiveDialogContent as DialogContent,
  ResponsiveDialogDescription as DialogDescription, ResponsiveDialogFooter as DialogFooter,
  ResponsiveDialogHeader as DialogHeader, ResponsiveDialogTitle as DialogTitle,
} from '@/components/responsive-dialog'
import { useIsMobileApp } from '@/hooks/use-mobile'
import { Input } from '@/components/ui/input'
import { getFilePathOptions } from '@/lib/workspace'
import useArticleStore from '@/stores/article'
import useSettingStore from '@/stores/setting'
import { cn } from '@/lib/utils'
import { isInvalidFolderMoveTarget } from './file-dnd'
import { forgetLastMove, moveEntries } from './file-moves'
import { checkDirectory, closeConflicts, useFileDialogs, workspaceGuard } from './file-targets'
import { validateFileTreeName } from './file-tree-action-policy'

function PathList({ paths }: { paths: string[] }) {
  return (
    <ul data-vaul-no-drag className="max-h-64 space-y-1 overflow-auto rounded-md border bg-muted/30 p-3 text-sm">
      {paths.map((path, index) => <li key={index} className="break-all">{path}</li>)}
    </ul>
  )
}

type MoveProps = { onMoved?: (paths: string[]) => void }

function MoveDialog({ paths, onMoved }: { paths: string[] } & MoveProps) {
  const mobile = useIsMobileApp()
  const t = useTranslations('article.file.operations')
  const [directories, setDirectories] = useState<string[]>([''])
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [limit, setLimit] = useState(100)
  const close = () => useFileDialogs.setState({ move: undefined })

  useEffect(() => {
    let disposed = false
    const assertCurrent = workspaceGuard()
    async function load() {
      const queue = ['']
      for (let i = 0; i < queue.length && !disposed;) {
        const batch = queue.slice(i, i + 6)
        i += batch.length
        const found = await Promise.all(batch.map(async parent => {
          const options = await getFilePathOptions(parent)
          const children = await readDir(options.path, { baseDir: options.baseDir }).catch(() => {
            if (!disposed) setError(t('readFailed'))
            return []
          })
          return children.flatMap(child => {
            if (!child.isDirectory || child.isSymlink || child.name.startsWith('.')) return []
            const path = parent ? parent + '/' + child.name : child.name
            return paths.some(source => isInvalidFolderMoveTarget(source, path)) ? [] : [path]
          })
        }))
        assertCurrent()
        if (disposed) return
        const next = found.flat()
        queue.push(...next)
        if (next.length) setDirectories(current => [...new Set([...current, ...next])])
      }
    }
    void load().catch(() => { if (!disposed) setError(t('readFailed')) })
    return () => { disposed = true }
  }, [paths, t])

  const visible = directories.filter(path => (path || t('rootName')).toLowerCase().includes(query.trim().toLowerCase()))
  const selectedVisible = visible.slice(0, limit).includes(selected)

  async function createFolder() {
    const value = name.trim()
    if (saving || !selectedVisible || validateFileTreeName(value) || value.startsWith('.')) return
    const assertCurrent = workspaceGuard()
    setSaving(true)
    const path = selected ? selected + '/' + value : value
    try {
      await checkDirectory(selected)
      const options = await getFilePathOptions(path)
      assertCurrent()
      await mkdir(options.path, { baseDir: options.baseDir })
      assertCurrent()
      useArticleStore.getState().insertLocalEntry(path, true)
      setDirectories(previous => [...new Set([path, ...previous])])
      setSelected(path)
      setQuery('')
      setCreating(false)
      setName('')
      setError('')
    } catch { setError(t('createFailed')) }
    finally { setSaving(false) }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close() }}>
      <DialogContent className={mobile ? 'px-4 pb-[env(safe-area-inset-bottom)]' : 'sm:max-w-md'}
        onOpenAutoFocus={event => { if (mobile) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>{t('moveTo')}</DialogTitle>
          <DialogDescription className="break-all">{t('destination', { count: paths.length, path: selected || t('rootName') })}</DialogDescription>
        </DialogHeader>
        <Input autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) event.currentTarget.blur()
          }}
          aria-label={t('findFolder')} placeholder={t('findFolder')} value={query}
          onChange={event => { setQuery(event.target.value); setLimit(100) }} />
        <div data-vaul-no-drag className="my-2 h-56 min-h-24 overflow-y-auto overscroll-contain rounded-md border p-1">
          {!visible.length && <p role="status" className="p-3 text-sm text-muted-foreground">{t('noFolders')}</p>}
          {visible.slice(0, limit).map(path => (
            <button key={path} type="button" title={path || t('rootName')} disabled={saving}
              aria-pressed={path === selected} onClick={() => setSelected(path)}
              className={cn('flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent', mobile && 'min-h-12', path === selected && 'bg-accent')}>
              <Folder className="size-4 shrink-0" /><span className="flex-1 truncate">{path || t('rootName')}</span>
              {selected === path && <Check className="size-4 shrink-0" />}
            </button>
          ))}
          {visible.length > limit && <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 100)}>{t('more')}</Button>}
        </div>
        {creating && (
          <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void createFolder() }}>
            <Input autoFocus autoCapitalize="off" autoCorrect="off" spellCheck={false}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
              }} aria-label={t('folderName')} placeholder={t('folderName')} value={name} onChange={event => setName(event.target.value)} />
            <Button variant="secondary" disabled={saving || !selectedVisible || !!validateFileTreeName(name) || name.trim().startsWith('.')}>{t('create')}</Button>
          </form>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className={mobile ? 'flex-row flex-wrap items-center px-0' : undefined}>
          <Button variant="ghost" className="mr-auto" disabled={saving || (!creating && !selectedVisible)} onClick={() => setCreating(!creating)}><FolderPlus />{t('newFolder')}</Button>
          <Button variant="outline" disabled={saving} onClick={close}>{t('cancel')}</Button>
          <Button disabled={saving || !selectedVisible || creating || paths.every(path => path.split('/').slice(0, -1).join('/') === selected)}
            onClick={() => {
              close()
              void moveEntries(paths, selected).then(moved => {
                if (moved) onMoved?.(paths)
              })
            }}>{t('move')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function FileOperationDialogs({ onMoved }: MoveProps = {}) {
  const { move, conflicts, updated } = useFileDialogs()
  const common = useTranslations('common')
  const mobile = useIsMobileApp()
  const t = useTranslations('article.file.operations')
  useEffect(() => {
    function clearDialogs() {
      closeConflicts('cancel')
      useFileDialogs.setState({ move: undefined, updated: undefined })
    }
    const unsubscribe = useSettingStore.subscribe((next, prev) => {
      if (next.workspacePath !== prev.workspacePath || next.primaryBackupMethod !== prev.primaryBackupMethod) {
        forgetLastMove()
        clearDialogs()
      }
    })
    return () => { unsubscribe(); clearDialogs() }
  }, [])
  return (
    <>
      {move && <MoveDialog paths={move} onMoved={onMoved} />}
      {conflicts && (
        <Dialog open onOpenChange={open => { if (!open) closeConflicts('cancel') }}>
          <DialogContent className={mobile ? 'px-4 pb-[env(safe-area-inset-bottom)]' : 'sm:max-w-md'}>
            <DialogHeader>
              <DialogTitle>{t('conflicts', { count: conflicts.paths.length })}</DialogTitle>
              <DialogDescription>{t('conflictHint')}</DialogDescription>
            </DialogHeader>
            <PathList paths={conflicts.paths} />
            <DialogFooter>
              <Button variant="outline" onClick={() => closeConflicts('cancel')}>{t('cancel')}</Button>
              <Button variant="secondary" onClick={() => closeConflicts('skip')}>{t('skip')}</Button>
              <Button onClick={() => closeConflicts('keep')}>{t('keep')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {updated && (
        <Dialog open onOpenChange={open => { if (!open) useFileDialogs.setState({ updated: undefined }) }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('links', { count: updated.length })}</DialogTitle>
              <DialogDescription>{t('localOnly')}</DialogDescription>
            </DialogHeader>
            <PathList paths={updated} />
            {mobile && <DialogFooter>
              <Button variant="outline" onClick={() => useFileDialogs.setState({ updated: undefined })}>{common('close')}</Button>
            </DialogFooter>}
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
