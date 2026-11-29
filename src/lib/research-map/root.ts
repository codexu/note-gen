import { getWorkspaceAbsolutePath } from '@/lib/workspace'
import type { ResearchRootInfo } from './types'

export type ResearchRootCheck = { status: 'ok'; root: string } | { status: 'alias' | 'unavailable' | 'unsupported' }
export interface ResearchRootDeps {
  absoluteRoot: () => Promise<string>
  invoke: (command: 'inspect_research_root', args: { path: string }) => Promise<unknown>
}

const defaultDeps: ResearchRootDeps = {
  absoluteRoot: getWorkspaceAbsolutePath,
  invoke: async (command, args) => (await import('@tauri-apps/api/core')).invoke(command, args),
}

/** 研究範圍的根目錄檢查。只有桌面命令明確回報「不是 alias」才算 ok，其他一律 fail closed；不修改工作區設定。 */
export async function inspectResearchRoot(deps: ResearchRootDeps = defaultDeps): Promise<ResearchRootCheck> {
  let root: string
  try {
    root = await deps.absoluteRoot()
  } catch {
    return { status: 'unavailable' }
  }
  try {
    const info = await deps.invoke('inspect_research_root', { path: root }) as Partial<ResearchRootInfo> | null | undefined
    if (info?.isSymlinkAlias === true) return { status: 'alias' }
    return info?.isSymlinkAlias === false ? { status: 'ok', root } : { status: 'unsupported' }
  } catch (error) {
    // research_scope.rs 的錯誤字串；其他錯誤代表這個平台沒有註冊命令（例如 mobile）。
    return { status: /RESEARCH_ROOT_(UNAVAILABLE|NOT_DIRECTORY)/.test(String(error)) ? 'unavailable' : 'unsupported' }
  }
}
