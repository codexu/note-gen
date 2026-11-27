import type { ParsedMoc } from '@/lib/moc/parse'
import { projectResearchGraph } from './projection'
import type { QuestionEdit, ResearchScope, ResearchWorkspace, ResolveNote } from './types'

export function createResearchWorkspace(scope: ResearchScope, moc: ParsedMoc, now: number): ResearchWorkspace {
  if (!moc.isMoc || !moc.id || !scope.vaultIdentity) throw new Error('INVALID_MOC')
  return { id: crypto.randomUUID(), schemaVersion: 1, scope: { ...scope }, mocId: moc.id, revision: 0, createdAt: now, updatedAt: now, questions: [], layout: {}, selectedMaterials: [] }
}

export function rebindResearchWorkspace(workspace: ResearchWorkspace, previous: ResearchScope, next: ResearchScope): ResearchWorkspace {
  if (workspace.scope.vaultIdentity !== previous.vaultIdentity) throw new Error('SCOPE_MISMATCH')
  return { ...workspace, scope: { ...next }, revision: workspace.revision + 1 }
}

/** moc 供章節父節點與 set-layout 驗證；要定位投影中的筆記節點，還需傳同一份 snapshot 的 resolveNote。 */
export function applyQuestionEdit(workspace: ResearchWorkspace, edit: QuestionEdit, expectedRevision: number, now: number, moc?: ParsedMoc, resolveNote: ResolveNote = () => null): ResearchWorkspace {
  if (workspace.revision !== expectedRevision) throw new Error('STALE_REVISION')
  const root = `m:${workspace.mocId}`
  const ids = new Set(workspace.questions.map(q => q.id))
  const exists = (id: string) => id === root || (moc?.id === workspace.mocId && [...moc.chapters, ...(moc.unsorted ? [moc.unsorted] : [])].some(chapter => id === `c:${chapter.id ?? `${moc.id}:unsorted`}`)) || ids.has(id)
  let questions = workspace.questions.map(q => ({ ...q }))
  let layout = { ...workspace.layout }
  if (edit.type === 'add' || edit.type === 'move') {
    const id = edit.type === 'add' ? edit.question.id : edit.id
    const parentId = edit.type === 'add' ? edit.question.parentRef : edit.parentRef
    if (!id.startsWith('q:') || (edit.type === 'add' ? ids.has(id) : !ids.has(id)) || !exists(parentId)) throw new Error('INVALID_PARENT')
    // 已保存的工作稿可能含不經過 id 的循環，走訪必須有界。
    const seen = new Set<string>()
    let cursor: string = parentId
    while (cursor.startsWith('q:')) {
      if (cursor === id || seen.has(cursor)) throw new Error('CYCLE')
      seen.add(cursor)
      cursor = questions.find(q => q.id === cursor)?.parentRef ?? ''
    }
    if (edit.type === 'add') questions.push({ ...edit.question })
    else questions = questions.map(q => q.id === id ? { ...q, parentRef: parentId } : q)
  } else if (edit.type === 'remove') {
    if (!ids.has(edit.id)) throw new Error('INVALID_PARENT')
    const removed = new Set([edit.id])
    let size: number
    do { size = removed.size; for (const q of questions) if (removed.has(q.parentRef)) removed.add(q.id) } while (removed.size !== size)
    questions = questions.filter(q => !removed.has(q.id))
    layout = Object.fromEntries(Object.entries(layout).filter(([id]) => !removed.has(id)))
  } else if (edit.type === 'rename') {
    if (!ids.has(edit.id)) throw new Error('INVALID_PARENT')
    questions = questions.map(q => q.id === edit.id ? { ...q, text: edit.text } : q)
  } else {
    const projected = () => moc?.isMoc === true && moc.id === workspace.mocId && projectResearchGraph(workspace, moc, resolveNote).nodes.some(node => node.instanceId === edit.id)
    if (!exists(edit.id) && !projected()) throw new Error('INVALID_PARENT')
    layout[edit.id] = { ...edit.layout }
  }
  return { ...workspace, revision: workspace.revision + 1, updatedAt: now, questions, layout }
}
