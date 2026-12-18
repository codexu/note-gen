import type { Node } from '@tiptap/pm/model'
import { countWritingCharacters, type EditorStatistics } from '@/lib/editor-statistics'

const metrics = new WeakMap<Node, ReturnType<typeof measure>>()

function measure(node: Node) {
  const text = node.textContent
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu)?.length ?? 0
  return { han, words, length: countWritingCharacters(text) }
}

export function blockStatistics(doc: Node): EditorStatistics {
  let characters = 0
  let han = 0
  let words = 0
  doc.forEach(node => {
    let count = metrics.get(node)
    if (!count) {
      count = measure(node)
      metrics.set(node, count)
    }
    han += count.han
    words += count.words
    characters += count.length
  })
  return { characters, readingMinutes: characters ? Math.max(1, Math.ceil(han / 300 + words / 200)) : 0 }
}
