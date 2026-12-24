// Each paragraph and the exact whitespace between paragraphs have separate
// addresses in the base. No Markdown rendering, newline conversion or line dedup.
type Block = { text: string; start: number; end: number; heading: boolean }
type Document = { text: string; blocks: Block[]; newline: string }
type Changes = Map<number, string>
export const mergeByteLimit = 256 * 1024

function parse(text: string): Document | undefined {
  if (!text.trim() || text.length > mergeByteLimit || /[\0\t\uFEFF\u2028\u2029]/.test(text)) return
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(newline)
  const blocks: Block[] = []
  const seen = new Set<string>()
  let offset = 0
  let separated = true
  for (const line of lines) {
    if (/[\r\n]/.test(line)) return
    if (!line) {
      separated = true
    } else {
      const heading = /^#{1,6} [^ ]/.test(line)
      // Restrict the first release to prose and unchanged ATX headings.
      // In particular, do not try to infer where a nested block might end.
      if (/^\s|\s$|^[-+=>:~]|^\d+[.)](?: |$)|[\\|$<>*~_^\[\]{}\x60]/.test(line)
        || (!heading && line.startsWith('#'))) return
      const last = blocks.at(-1)
      if (!separated && last && !last.heading && !heading) {
        last.end = offset + line.length
      } else {
        if (blocks.length >= 2048) return
        blocks.push({ text: '', start: offset, end: offset + line.length, heading })
      }
      separated = false
    }
    offset += line.length + newline.length
  }
  for (const block of blocks) {
    block.text = text.slice(block.start, block.end)
    // A repeated anchor can turn deletion or movement into an apparent edit.
    if (seen.has(block.text)) return
    seen.add(block.text)
  }
  return { text, blocks, newline }
}

function gap(doc: Document, from: number, to = from) {
  return doc.text.slice(doc.blocks[from - 1]?.end ?? 0, doc.blocks[to]?.start ?? doc.text.length)
}

// Even slots are gaps, odd slots are paragraphs. Match unique, ordered
// anchors in linear time. Reject moves, deletions and ambiguous replacements.
function changes(base: Document, next: Document, verify = false): Changes | undefined {
  if (base.newline !== next.newline) return
  const positions = new Map(base.blocks.map((block, i) => [block.text, i]))
  const edits: Changes = new Map()
  let a = 0, b = 0
  for (let j = 0; j <= next.blocks.length; j++) {
    const i = j === next.blocks.length ? base.blocks.length : positions.get(next.blocks[j].text)
    if (i === undefined) continue
    if (i < a) return
    if (i === a && j > b) {
      const added = next.blocks.slice(b, j)
      if (added.some(block => block.heading)) return
      const blank = base.newline.repeat(2)
      const oldGap = gap(base, a)
      if (a && a < base.blocks.length && oldGap !== blank) return
      if (gap(next, b) !== (a ? blank : oldGap)
        || gap(next, j) !== (i < base.blocks.length ? blank : oldGap)) return
      for (let k = b + 1; k < j; k++) if (gap(next, k) !== blank) return
      edits.set(2 * a, gap(next, b, j))
    } else {
      if (i - a !== j - b || (!verify && i - a > 1) || gap(base, a) !== gap(next, b)) return
      for (let k = 0; k < i - a; k++) {
        if (base.blocks[a + k].heading || next.blocks[b + k].heading
          || gap(base, a + k + 1) !== gap(next, b + k + 1)) return
        edits.set(2 * (a + k) + 1, next.blocks[b + k].text)
      }
    }
    a = i + 1
    b = j + 1
  }
  return edits
}

function render(base: Document, edits: Changes) {
  const output: string[] = []
  for (const [i, block] of base.blocks.entries()) {
    output.push(edits.get(i * 2) ?? gap(base, i), edits.get(i * 2 + 1) ?? block.text)
  }
  output.push(edits.get(base.blocks.length * 2) ?? gap(base, base.blocks.length))
  return output.join('')
}

export function mergeMarkdown(baseText: string, localText: string, remoteText: string): string | undefined {
  const base = parse(baseText), local = parse(localText), remote = parse(remoteText)
  if (!base || !local || !remote) return
  const left = changes(base, local), right = changes(base, remote)
  if (!left?.size || !right?.size || render(base, left) !== localText || render(base, right) !== remoteText) return
  for (const [slot, text] of left) {
    if (right.has(slot) && right.get(slot) !== text) return
  }
  const combined = new Map([...left, ...right])
  const result = render(base, combined)
  const parsed = parse(result)
  if (!parsed) return
  // Re-parse the actual result. Both original documents must be recoverable
  // by projecting those exact slots, including their original line endings.
  const actual = changes(base, parsed, true)
  if (!actual || actual.size !== combined.size) return
  for (const [slot, text] of combined) if (actual.get(slot) !== text) return
  const project = (side: Changes) => render(base, new Map([...actual].filter(([slot]) => side.has(slot))))
  if (project(left) !== localText || project(right) !== remoteText) return
  return result
}
