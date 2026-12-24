'use client'

import { Button } from "@/components/ui/button"
import useSettingStore from "@/stores/setting"
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { BaseDirectory, exists, mkdir } from "@tauri-apps/plugin-fs"
import { platform } from '@tauri-apps/plugin-os'
import { useTranslations } from 'next-intl'
import useArticleStore from "@/stores/article"
import { useSkillsStore } from "@/stores/skills"
import { X, FolderOpen, History, Trash2, ChevronDown, Loader2 } from "lucide-react"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command"
import {
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTrigger,
} from "@/components/responsive-popover"
import { type ReactNode, useState } from "react"
import { useWorkspaceDisplayName } from "@/hooks/use-workspace-display-name"
import { Field, FieldDescription, FieldTitle } from "@/components/ui/field"
import { toast } from "@/hooks/use-toast"
import { prepareActiveEditorDeactivationDurably } from "@/lib/editor-deactivation"
import {
  getIOSWorkspaceFolderAccess,
  pickIOSSyncFolder,
  releaseIOSSyncFolder,
  restoreIOSWorkspaceFolderAccess,
  setIOSWorkspaceFolderAccess,
  type IOSFolderAccess,
} from '@/lib/sync/cloud-folder'

export function WorkspaceSwitcher({ renderTrigger, selectionOnly = false, description }: {
  renderTrigger?: (action: { label: string; disabled: boolean; onSelect: () => void }) => ReactNode
  selectionOnly?: boolean
  description?: string
}) {
  const {
    workspacePath,
    setWorkspacePath,
    workspaceHistory,
    removeWorkspaceHistory,
    clearWorkspaceHistory
  } = useSettingStore()
  const {loadWorkspaceCollapsibleList, loadFileTree, setActiveFilePath} = useArticleStore()
  const { refreshSkills } = useSkillsStore()
  const t = useTranslations('settings.file')
  const getWorkspaceDisplayName = useWorkspaceDisplayName()
  const [open, setOpen] = useState(false)
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false)
  const choices = selectionOnly
    ? workspaceHistory.filter(path => path && path !== workspacePath)
    : workspaceHistory

  // 选择工作区目录
  async function handleSelectWorkspace() {
    try {
      if (platform() === 'ios') {
        const selected = await pickIOSSyncFolder()
        if (selected) await switchWorkspace(selected.path, selected)
        return
      }

      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t('workspace.select')
      })
      
      if (selected) {
        const path = selected as string
        await switchWorkspace(path)
      }
    } catch (error) {
      console.error('选择工作区失败:', error)
      toast({
        title: t('workspace.select'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  async function prepareWorkspaceSwitch() {
    const articleState = useArticleStore.getState()
    if (!await prepareActiveEditorDeactivationDurably(articleState.activeFilePath)) {
      return false
    }
    await articleState.flushAllPendingArticleSaves()
    await articleState.settleAllVectorCalculations()
    return true
  }

  async function restoreWorkspaceContent() {
    await setActiveFilePath('', true, { deactivationAlreadyPrepared: true })
    const lastActivePath = await loadWorkspaceCollapsibleList()
    await loadFileTree()
    if (lastActivePath) {
      await setActiveFilePath(lastActivePath, true, {
        deactivationAlreadyPrepared: true,
        createIfMissing: false,
      })
    }
  }

  // 切换工作区（统一处理文件树、上次文件、Skills 和失败回滚）
  async function switchWorkspace(path: string, selectedIOSAccess?: IOSFolderAccess) {
    if (switchingWorkspace || path === workspacePath) return
    if (!await prepareWorkspaceSwitch()) return

    const previousWorkspacePath = workspacePath
    const isIOS = platform() === 'ios'
    const previousIOSAccess = isIOS ? await getIOSWorkspaceFolderAccess() : null
    setSwitchingWorkspace(true)
    let nextIOSAccess = selectedIOSAccess
    let nextWorkspacePath = path
    try {
      if (isIOS && path) {
        nextIOSAccess ??= await restoreIOSWorkspaceFolderAccess(path) ?? undefined
        if (!nextIOSAccess) {
          throw new Error(t('workspace.iosAccessRequired'))
        }
        if (selectedIOSAccess && nextIOSAccess.path !== path) {
          throw new Error(t('workspace.iosFolderMismatch'))
        }
        nextWorkspacePath = nextIOSAccess.path
        await setIOSWorkspaceFolderAccess(nextIOSAccess)
      } else if (isIOS) {
        await setIOSWorkspaceFolderAccess(null)
      }

      await setWorkspacePath(nextWorkspacePath)
      await restoreWorkspaceContent()
      await refreshSkills()
      if (
        previousIOSAccess?.bookmarkBase64
        && previousIOSAccess.bookmarkBase64 !== nextIOSAccess?.bookmarkBase64
      ) {
        await releaseIOSSyncFolder(previousIOSAccess.bookmarkBase64).catch(() => undefined)
      }
    } catch (error) {
      console.error('切换工作区失败:', error)

      try {
        if (!await prepareWorkspaceSwitch()) {
          throw new Error('无法在回滚工作区前保存当前编辑内容')
        }
        if (isIOS) await setIOSWorkspaceFolderAccess(previousIOSAccess)
        await setWorkspacePath(previousWorkspacePath)
        await restoreWorkspaceContent()
        await refreshSkills()
      } catch (rollbackError) {
        console.error('恢复原工作区失败:', rollbackError)
      }

      if (
        isIOS
        && nextIOSAccess?.bookmarkBase64
        && nextIOSAccess.bookmarkBase64 !== previousIOSAccess?.bookmarkBase64
      ) {
        await releaseIOSSyncFolder(nextIOSAccess.bookmarkBase64).catch(() => undefined)
      }

      toast({
        title: t('workspace.switchFailed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      setSwitchingWorkspace(false)
    }
  }


  // 清空所有历史记录
  async function handleClearHistory() {
    await clearWorkspaceHistory()
  }

  // 重置为默认工作区
  async function handleResetWorkspace() {
    try {
      // 确保默认目录存在
      const exists1 = await exists('article', { baseDir: BaseDirectory.AppData })
      if (!exists1) {
        await mkdir('article', { baseDir: BaseDirectory.AppData })
      }
      await switchWorkspace('')
    } catch (error) {
      console.error('重置工作区失败:', error)
      toast({
        title: t('workspace.switchFailed'),
        variant: 'destructive',
      })
    }
  }

  return (
    <ResponsivePopover open={open} onOpenChange={setOpen} mobileTitle={t('workspace.current')}>
      {renderTrigger ? renderTrigger({
        label: t('workspace.select'),
        disabled: switchingWorkspace,
        onSelect: () => setOpen(true),
      }) : (
        <ResponsivePopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={t('workspace.current')}
            disabled={switchingWorkspace}
            className="w-full justify-between p-3 h-auto text-left font-normal"
          >
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <FolderOpen className="w-4 h-4 flex-shrink-0" />
              <span className="truncate text-sm">
                {getWorkspaceDisplayName(workspacePath, t('workspace.default'))}
              </span>
            </div>
            {switchingWorkspace ? (
              <Loader2 className="ml-2 h-4 w-4 shrink-0 animate-spin opacity-50" />
            ) : (
              <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
            )}
          </Button>
        </ResponsivePopoverTrigger>
      )}
      <ResponsivePopoverContent className={selectionOnly ? 'w-80 max-w-[calc(100vw-2rem)] p-0' : 'w-full p-0'} align={selectionOnly ? 'end' : 'start'}>
        {description && <p className="border-b px-3 py-2 text-sm text-muted-foreground">{description}</p>}
        <Command>
          <CommandInput placeholder={t('workspace.searchPlaceholder')} />
          <CommandList>
            <CommandEmpty>{t('workspace.noResults')}</CommandEmpty>

            {/* 选择新工作区 */}
            <CommandGroup heading={t('workspace.actions')}>
              <CommandItem
                disabled={switchingWorkspace}
                onSelect={() => {
                  setOpen(false)
                  handleSelectWorkspace()
                }}
              >
                <FolderOpen className="mr-2 h-4 w-4" />
                {t('workspace.select')}
              </CommandItem>
              {workspacePath && (
                <CommandItem
                  disabled={switchingWorkspace}
                  onSelect={() => {
                    setOpen(false)
                    handleResetWorkspace()
                  }}
                >
                  <History className="mr-2 h-4 w-4" />
                  {t(selectionOnly ? 'workspace.default' : 'workspace.reset')}
                </CommandItem>
              )}
            </CommandGroup>

            {/* 历史路径 */}
            {choices.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading={t('workspace.history')}>
                  {choices.map(path => (
                    <CommandItem
                      key={path}
                      value={`${getWorkspaceDisplayName(path, t('workspace.default'))} ${path}`}
                      disabled={switchingWorkspace}
                      onSelect={() => {
                        setOpen(false)
                        switchWorkspace(path)
                      }}
                    >
                      <div className="flex items-center justify-between w-full group">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <FolderOpen className="h-4 w-4 flex-shrink-0" />
                          <span className="min-w-0" title={path}>
                            <span className="block truncate">{getWorkspaceDisplayName(path, t('workspace.default'))}</span>
                            {selectionOnly && <span className="block break-all text-xs text-muted-foreground">{path}</span>}
                          </span>
                        </div>
                        {!selectionOnly && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="size-8 p-0 text-destructive md:size-6 md:opacity-0 md:group-hover:opacity-100"
                            onClick={(e) => {
                              e.stopPropagation()
                              removeWorkspaceHistory(path)
                            }}
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        )}
                      </div>
                    </CommandItem>
                  ))}
                  {!selectionOnly && choices.length > 1 && (
                    <CommandItem
                      onSelect={() => {
                        setOpen(false)
                        handleClearHistory()
                      }}
                      className="text-destructive"
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      {t('workspace.clearHistory')}
                    </CommandItem>
                  )}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  )
}

export function SettingWorkspace({ showTitle = true }: { showTitle?: boolean }) {
  const t = useTranslations('settings.file')

  return (
    <Field>
      {showTitle ? <FieldTitle>{t('workspace.current')}</FieldTitle> : null}
      <div className="flex flex-col gap-3">
        <WorkspaceSwitcher />
      </div>
      <FieldDescription>{t('workspace.desc')}</FieldDescription>
    </Field>
  )
}
