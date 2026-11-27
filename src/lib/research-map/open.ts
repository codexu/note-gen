// 研究圖開原筆記（ALMNC-96.3）。只認 N 編號：點下去才重新解析目前路徑，改名或原路徑被別的筆記佔用都不會開錯。
import { revealInFileTree } from '@/lib/daily/note-io'
import emitter from '@/lib/emitter'
import useArticleStore from '@/stores/article'
import { resolveResearchNotes, type ResearchNoteSnapshot } from './scope'
import type { ResearchScope } from './types'

export type ResearchOpenResult =
  | 'opened'
  /** 這個 N 現在定位不到（已刪除、換庫、索引還沒好、檔案編號對不上）。 */
  | 'not-found'
  | 'failed'
  /** 解析途中使用者已經離開，不動畫面。 */
  | 'cancelled'

export interface ResearchOpenDeps {
  resolve: (scope: ResearchScope, noteIds: readonly string[]) => Promise<ResearchNoteSnapshot>
  reveal: (path: string) => Promise<void>
  setActiveFilePath: (path: string, autoSync: boolean, options: { createIfMissing: false }) => Promise<void>
  activeFilePath: () => string
  showEditor: () => void
}

const defaultDeps: ResearchOpenDeps = {
  resolve: (scope, noteIds) => resolveResearchNotes(scope, noteIds),
  reveal: path => revealInFileTree(path),
  setActiveFilePath: (path, autoSync, options) => useArticleStore.getState().setActiveFilePath(path, autoSync, options),
  activeFilePath: () => useArticleStore.getState().activeFilePath,
  showEditor: () => emitter.emit('show-editor'),
}

export async function openResearchNote(
  scope: ResearchScope,
  noteId: string,
  deps: ResearchOpenDeps = defaultDeps,
  stillWanted: () => boolean = () => true,
): Promise<ResearchOpenResult> {
  try {
    const note = (await deps.resolve(scope, [noteId])).get(noteId)
    if (!stillWanted()) return 'cancelled'
    if (!note) return 'not-found'
    await deps.reveal(note.path)
    // 開研究圖是看，不是寫：檔案剛好不見時不能生出一個空白檔。
    await deps.setActiveFilePath(note.path, true, { createIfMissing: false })
    if (deps.activeFilePath() !== note.path) return 'failed'
    deps.showEditor()
    return 'opened'
  } catch (error) {
    console.warn('[research-map] open note failed:', error)
    return 'failed'
  }
}
