// 研究圖開原筆記（ALMNC-96.3）。只認 N 編號：點下去才重新解析目前路徑，改名或原路徑被別的筆記佔用都不會開錯。
import { revealInFileTree } from '@/lib/daily/note-io'
import emitter from '@/lib/emitter'
import useArticleStore from '@/stores/article'
import { currentResearchScope, resolveResearchNotes, type ResearchNoteSnapshot } from './scope'
import type { ResearchScope } from './types'

export type ResearchOpenResult =
  | 'opened'
  /** 這個 N 現在定位不到（已刪除、換庫、索引還沒好、檔案編號對不上）。 */
  | 'not-found'
  | 'failed'
  /** 等待途中使用者已經離開（收起研究圖、換領域或換筆記庫），之後的步驟都不做。 */
  | 'cancelled'

export interface ResearchOpenDeps {
  resolve: (scope: ResearchScope, noteIds: readonly string[]) => Promise<ResearchNoteSnapshot>
  reveal: (path: string) => Promise<void>
  setActiveFilePath: (path: string, autoSync: boolean, options: { createIfMissing: false }) => Promise<void>
  activeFilePath: () => string
  showEditor: () => void
  currentScope: () => Promise<ResearchScope>
}

const defaultDeps: ResearchOpenDeps = {
  resolve: (scope, noteIds) => resolveResearchNotes(scope, noteIds),
  reveal: path => revealInFileTree(path),
  setActiveFilePath: (path, autoSync, options) => useArticleStore.getState().setActiveFilePath(path, autoSync, options),
  activeFilePath: () => useArticleStore.getState().activeFilePath,
  showEditor: () => emitter.emit('show-editor'),
  currentScope: currentResearchScope,
}

export async function openResearchNote(
  scope: ResearchScope,
  noteId: string,
  deps: ResearchOpenDeps = defaultDeps,
  stillWanted: () => boolean = () => true,
): Promise<ResearchOpenResult> {
  /** 每個 await 之後都要再問：筆記庫沒換，而且使用者還在原本的研究圖上。 */
  const stillHere = async () => {
    const current = await deps.currentScope()
    // stillWanted 是同步的，放最後：它回答到下一步之間不能再有 await。
    return current.vaultIdentity === scope.vaultIdentity && stillWanted()
  }
  try {
    const note = (await deps.resolve(scope, [noteId])).get(noteId)
    if (!await stillHere()) return 'cancelled'
    if (!note) return 'not-found'
    await deps.reveal(note.path)
    if (!await stillHere()) return 'cancelled'
    // 開研究圖是看，不是寫：檔案剛好不見時不能生出一個空白檔。
    await deps.setActiveFilePath(note.path, true, { createIfMissing: false })
    // 開檔本身也可能讓研究圖收起來（例如剛點過左側欄的收起規則）：那樣編輯器已經露出來，不用再叫它。
    if (!await stillHere()) return 'cancelled'
    if (deps.activeFilePath() !== note.path) return 'failed'
    deps.showEditor()
    return 'opened'
  } catch (error) {
    console.warn('[research-map] open note failed:', error)
    return 'failed'
  }
}
