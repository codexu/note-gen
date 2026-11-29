import type { WikiPageListEntry } from '@/db/wiki'
import type { WikiSourceReference, WikiSourceState } from '@/types/wiki'

export interface WikiGraphNode {
  id: string
  kind: 'topic' | 'source'
  title: string
  filePath?: string
  pageId?: string
  summaryVersion?: string
  source?: WikiSourceReference
  neighbors: string[]
}

export function buildWikiGraph(pages: WikiPageListEntry[], sources: WikiSourceState[]) {
  const nodes = new Map<string, WikiGraphNode>()
  const edges = new Map<string, { id: string; source: string; target: string }>()

  function addSource(source: WikiSourceReference) {
    const id = `source:${source.stableId}`
    const existing = nodes.get(id)
    if (existing) return existing
    const node: WikiGraphNode = { id, kind: 'source', title: source.title || source.locator.filePath || source.stableId,
      source, neighbors: [] }
    nodes.set(id, node)
    return node
  }

  for (const state of sources) {
    if (state.status !== 'deleted' && state.status !== 'excluded') addSource(state.source)
  }

  for (const page of pages) {
    if (page.status === 'archived') continue
    const pageInfo = { pageId: page.id, filePath: page.filePath, summaryVersion: page.outputHash || String(page.updatedAt) }
    if (page.kind === 'source') {
      const source = page.sourceRefs[0]
      if (source) {
        const node = addSource(source)
        Object.assign(node, pageInfo)
      } else {
        const id = `summary:${page.id}`
        nodes.set(id, { id, kind: 'source', title: page.title, ...pageInfo, neighbors: [] })
      }
      continue
    }

    const id = `topic:${page.id}`
    const topic: WikiGraphNode = { id, kind: 'topic', title: page.title, ...pageInfo, neighbors: [] }
    nodes.set(id, topic)
    for (const reference of page.sourceRefs) {
      const source = addSource(reference)
      const edgeId = JSON.stringify([source.id, id])
      if (edges.has(edgeId)) continue
      edges.set(edgeId, { id: edgeId, source: source.id, target: id })
      topic.neighbors.push(source.id)
      source.neighbors.push(id)
    }
  }
  return { nodes, edges }
}
