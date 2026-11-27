import { formalEntries, targetKey, type MocChapter, type ParsedMoc } from '@/lib/moc/parse'
import type { ResearchGraph, ResearchNode, ResearchWorkspace, ResolveNote } from './types'

/**
 * 研究圖唯一的章節鍵產生處（投影與編輯驗證共用），依文件順序、尚未分章殿後。
 * 沒有 C 編號的一般章節比照 MOC 對帳（lib/moc/reconcile.ts chapterRef）以標題參照；同標題依序加 #2、#3。
 * 已知限制：這種章節改名（或同標題章節調換順序）後，原本存的位置與問題父節點會對不上；有 C 編號就不受影響。
 */
export function researchChapters(moc: ParsedMoc): Array<{ chapter: MocChapter; ref: `c:${string}`; missingId: boolean }> {
  const used = new Set<string>()
  const seen = new Map<string, number>()
  return [...moc.chapters, ...(moc.unsorted ? [moc.unsorted] : [])].map(chapter => {
    if (chapter.id) return { chapter, ref: `c:${chapter.id}` as const, missingId: false }
    if (chapter.unsorted) return { chapter, ref: `c:${moc.id}:unsorted` as const, missingId: false }
    const base = `c:${moc.id}:title:${targetKey(chapter.title)}` as const
    let count = seen.get(base) ?? 0
    let ref: `c:${string}`
    // 標題本身可能就叫「甲#2」，撞到已用的鍵就往下一號。
    do ref = ++count === 1 ? base : `${base}#${count}`
    while (used.has(ref))
    seen.set(base, count)
    used.add(ref)
    return { chapter, ref, missingId: true }
  })
}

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
  const chapterRefs = new Map<MocChapter, string>()
  for (const { chapter, ref, missingId } of researchChapters(moc)) {
    chapterRefs.set(chapter, ref)
    if (missingId) problems.push({ reason: 'invalid-moc', id: ref })
    add({ instanceId: ref, refId: ref, kind: 'chapter', parentRef: root, title: chapter.title })
  }
  for (const { entry, chapter } of formalEntries(moc)) {
    const note = resolveNote(workspace.scope, entry.target)
    if (!note || !/^N-\d{8}-\d{6}-[A-Z0-9]{4}$/.test(note.id)) {
      problems.push({ reason: 'missing-note', id: entry.target })
      continue
    }
    const parentRef = chapterRefs.get(chapter)!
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
