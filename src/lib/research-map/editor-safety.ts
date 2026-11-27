import {
  editorPathsCouldReferToSameFile, getCurrentEditorWorkspaceRoot, lockEditorPathsForMutation,
  markEditorPathMutation, prepareActiveEditorPathMutationDurably, runEditorPathWriteTransaction,
} from '@/lib/editor-deactivation'
import { hasEditorWindowForPaths } from '@/lib/editor-windows'
import { currentWorkspaceIdentity, inspectNote } from '@/lib/organize/vault-io'
import useArticleStore from '@/stores/article'
import { readingKey, useEditorReadingStore } from '@/stores/editor-reading'
import useSettingStore from '@/stores/setting'
import { currentResearchScope } from './scope'
import type { ResearchScope } from './types'

export class ResearchEditorBusy extends Error {
  constructor() {
    super('EditorBusy: 請先保存並關閉目標筆記的分頁或獨立編輯視窗')
    this.name = 'ResearchEditorBusy'
  }
}

export class ResearchTargetReadonly extends Error {
  constructor() {
    super('ResearchTargetReadonly: 目標筆記設成唯讀')
    this.name = 'ResearchTargetReadonly'
  }
}

/** Main-webview file transaction. The lock also prevents a new separate editor window opening. */
export async function withResearchEditorMutation<T>(
  scope: ResearchScope, targetPaths: readonly string[], operation: () => Promise<T>,
): Promise<T> {
  if (typeof window !== 'undefined' && window.location.pathname === '/editor-window') throw new ResearchEditorBusy()
  const assertScope = async () => {
    if ((await currentResearchScope()).vaultIdentity !== scope.vaultIdentity) throw new Error('SCOPE_MISMATCH')
  }
  await assertScope()
  const root = await getCurrentEditorWorkspaceRoot()
  const paths = [...new Set(targetPaths)].sort()
  if (!paths.length) throw new Error('RESEARCH_TARGET_MISSING')
  const openInMainView = () => {
    const article = useArticleStore.getState()
    const open = [article.activeFilePath, article.aiGeneratingFilePath ?? '', ...article.openTabs.map(tab => tab.path)]
    return paths.some(path => open.some(tab => tab && editorPathsCouldReferToSameFile(path, tab, root)))
  }
  const assertWritableTargets = () => {
    const { readOnlyFiles } = useEditorReadingStore.getState()
    const { workspacePath } = useSettingStore.getState()
    if (paths.some(path => readOnlyFiles[readingKey(workspacePath, path)])) throw new ResearchTargetReadonly()
  }
  const assertEditorsClosed = async () => {
    assertWritableTargets()
    if (openInMainView() || await hasEditorWindowForPaths(paths, root)) throw new ResearchEditorBusy()
  }
  await assertEditorsClosed()
  const unlock = lockEditorPathsForMutation(paths, root)
  if (!unlock) throw new ResearchEditorBusy()
  try {
    await assertEditorsClosed()
    if (!await prepareActiveEditorPathMutationDurably(useArticleStore.getState().activeFilePath, paths, root)) throw new ResearchEditorBusy()
    const queued: Array<() => boolean> = []
    let result: T | undefined
    const transact = async (index: number): Promise<boolean> => {
      if (index < paths.length) return runEditorPathWriteTransaction(paths[index], async ({ hasQueuedSave }) => {
        queued.push(hasQueuedSave)
        return transact(index + 1)
      }, root)
      await assertScope()
      await assertEditorsClosed()
      if (queued.some(hasQueuedSave => hasQueuedSave())) throw new ResearchEditorBusy()
      // inspectNote validates path, parents, symlinks and the active workspace before any write.
      const identity = await currentWorkspaceIdentity()
      if (identity !== scope.vaultIdentity) throw new Error('SCOPE_MISMATCH')
      for (const path of paths) await inspectNote(path, identity)
      result = await operation()
      return true
    }
    if (!await transact(0)) throw new ResearchEditorBusy()
    return result as T
  } finally {
    unlock()
  }
}

/** Call immediately after the checked file write, before ops or index bookkeeping. */
export function markResearchEditorMutation(path: string, workspaceRoot?: string): void {
  markEditorPathMutation(path, workspaceRoot)
}
