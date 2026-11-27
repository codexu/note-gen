import { formalEntries, type ParsedMoc } from '@/lib/moc/parse'
import type { ResearchGraph, ResearchNode, ResearchWorkspace, ResolveNote } from './types'

/** Pure synchronous view. The resolver must be made from a validated scope snapshot. */
export function projectResearchGraph(workspace: ResearchWorkspace, moc: ParsedMoc, resolveNote: ResolveNote): ResearchGraph {
  if (!moc.isMoc || moc.id !== workspace.mocId) throw new Error('SCOPE_MISMATCH')
  const nodes: ResearchNode[] = []
  const edges: ResearchGraph['edges'] = []
  const problems: ResearchGraph['problems'] = []
  const root = `m:${moc.id}`
  const add = (node: ResearchNode) => {
    nodes.push({ ...node, ...(workspace.layout[node.instanceId] ? { layout: workspace.layout[node.instanceId] } : {}) })
    if (node.parentRef) edges.push({ from: node.parentRef, to: node.instanceId })
  }
  add({ instanceId: root, refId: root, kind: 'moc', title: moc.name })
  for (const chapter of [...moc.chapters, ...(moc.unsorted ? [moc.unsorted] : [])]) {
    const ref = `c:${chapter.id ?? `${moc.id}:unsorted`}`
    add({ instanceId: ref, refId: ref, kind: 'chapter', parentRef: root, title: chapter.title })
  }
  for (const { entry, chapter } of formalEntries(moc)) {
    const note = resolveNote(workspace.scope, entry.target)
    if (!note || !/^N-\d{8}-\d{6}-[A-Z0-9]{4}$/.test(note.id)) {
      problems.push({ reason: 'missing-note', id: entry.target })
      continue
    }
    const parentRef = `c:${chapter.id ?? `${moc.id}:unsorted`}`
    const refId = `n:${note.id}`
    const instanceId = `${parentRef}/${refId}`
    // 同章節用不同寫法（編號與標題）連到同一則時只出一個節點，節點鍵不得重複。
    if (nodes.some(node => node.instanceId === instanceId)) continue
    add({ instanceId, refId, kind: 'note', parentRef, title: note.title, noteId: note.id, note })
  }
  for (const question of workspace.questions) {
    if (!nodes.some(node => node.refId === question.parentRef) && !workspace.questions.some(q => q.id === question.parentRef)) problems.push({ reason: 'invalid-parent', id: question.id })
    const seen = new Set<string>([question.id])
    let cursor: string = question.parentRef
    while (cursor.startsWith('q:')) {
      if (seen.has(cursor)) { problems.push({ reason: 'cycle', id: question.id }); break }
      seen.add(cursor)
      cursor = workspace.questions.find(q => q.id === cursor)?.parentRef ?? ''
    }
    add({ instanceId: question.id, refId: question.id, kind: 'question', parentRef: question.parentRef, title: question.text })
  }
  return { nodes, edges, problems, moc }
}
