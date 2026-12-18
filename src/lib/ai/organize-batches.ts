import { parseContextOverflowError } from './model-capacity'
import { estimateTokens } from './token-counter'

export interface OrganizePart {
  type: string
  created?: string
  text?: string
  description?: string
  url?: string
  image?: string
  fragment?: number
}

export type OrganizeProgress = { round: number; current: number; total: number } | 'final'

export class OrganizeInputLimit extends Error {}
export class OrganizeOutputLimit extends Error {}

type Send = (system: string, input: string, output: number, final: boolean) => Promise<string>

const MIN_INPUT = 128
const MESSAGE_OVERHEAD = 32
const MAX_ROUNDS = 6

// Measure the serialized data, including JSON escapes. Prefer a paragraph or sentence
// boundary near the end of the largest fitting slice, without splitting a surrogate pair.
function sliceEnd(value: string, start: number, budget: number) {
  let low = start
  let high = Math.min(value.length, start + budget * 4)
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(JSON.stringify(value.slice(start, mid))) <= budget) low = mid
    else high = mid - 1
  }
  if (low === value.length) return low
  if (/[\uD800-\uDBFF]/.test(value[low - 1])) low--
  const tail = value.slice(start + Math.floor((low - start) * 0.6), low)
  for (const separator of ['\n\n', '\n', '。', '. ', ' ']) {
    const index = tail.lastIndexOf(separator)
    if (index >= 0) return low - tail.length + index + separator.length
  }
  return low
}

function pack(parts: OrganizePart[], budget: number) {
  const batches: OrganizePart[][] = []
  let used = 1
  function add(part: OrganizePart) {
    const cost = estimateTokens(JSON.stringify(part)) + 1
    if (cost + 1 > budget) throw new OrganizeInputLimit()
    if (!batches.length || used + cost > budget) {
      batches.push([])
      used = 1
    }
    batches[batches.length - 1].push(part)
    used += cost
  }
  for (const part of parts) {
    if (estimateTokens(JSON.stringify(part)) + 2 <= budget) {
      add(part)
      continue
    }
    let fragment = 0
    for (const field of ['text', 'description', 'url'] as const) {
      const value = part[field]
      if (!value) continue
      let start = 0
      while (start < value.length) {
        const piece = {
          type: part.type, created: part.created, image: fragment ? undefined : part.image,
          fragment: ++fragment, [field]: '',
        }
        const room = budget - estimateTokens(JSON.stringify(piece)) - 2
        if (room < 8) throw new OrganizeInputLimit()
        const end = sliceEnd(value, start, room)
        if (end <= start) throw new OrganizeInputLimit()
        add({ ...piece, [field]: value.slice(start, end) })
        start = end
      }
    }
    if (!fragment) throw new OrganizeInputLimit()
  }
  return batches
}

// One instance per immutable selection. Only completed batches survive a pause,
// in memory, until the dialog closes or the user starts a different request.
export class OrganizeBatches {
  private round = 0
  private batches: OrganizePart[][] = []
  private done: string[] = []
  private sections: string[] = []
  private inputLimit = Infinity

  constructor(
    readonly modelKey: string,
    private parts: OrganizePart[],
    private readonly instructions: string,
    private readonly summarize: string,
    private context: number,
    private readonly maxOutput: number,
  ) {}

  get started() { return this.round > 0 }

  private get reserve() {
    return Math.min(this.maxOutput || 2048, Math.floor(this.context * 0.4))
  }

  private get sectionPrompt() {
    return this.summarize + `\nKeep this section under ${Math.max(1, Math.floor(this.reserve * 0.8))} tokens.`
  }

  private budget(prompt: string) {
    return Math.min(this.inputLimit, this.context - this.reserve - estimateTokens(prompt) - MESSAGE_OVERHEAD)
  }

  private shrink(error: unknown, size: number) {
    const overflow = parseContextOverflowError(error)
    if (!overflow.detected && !(error instanceof OrganizeOutputLimit)) throw error
    if (overflow.contextWindow) this.context = Math.min(this.context, overflow.contextWindow)
    if (size <= MIN_INPUT) throw error
    this.inputLimit = Math.max(MIN_INPUT, Math.floor(size / 2))
  }

  private joined() {
    return { text: this.sections.join('\n\n'), joined: true }
  }

  async run(send: Send, progress: (value: OrganizeProgress) => void, signal: AbortSignal) {
    try {
      return await this.process(send, progress, signal)
    } catch (error) {
      signal.throwIfAborted()
      // Never publish a subset. A local fallback is possible only once every
      // original record has been processed, and only for a capacity failure.
      if (this.sections.length && (error instanceof OrganizeInputLimit
        || error instanceof OrganizeOutputLimit || parseContextOverflowError(error).detected)) return this.joined()
      throw error
    }
  }

  private async process(send: Send, progress: (value: OrganizeProgress) => void, signal: AbortSignal) {
    for (;;) {
      signal.throwIfAborted()
      const input = JSON.stringify(this.parts)
      const size = estimateTokens(input)
      const finalPrompt = this.started
        ? this.instructions + '\nMerge the ordered partial notes into one note. Deduplicate overlaps and preserve source details.'
        : this.instructions

      if (!this.batches.length && size <= this.budget(finalPrompt)) {
        if (this.started) progress('final')
        try {
          const remaining = this.context - estimateTokens(finalPrompt) - MESSAGE_OVERHEAD - size
          const output = this.inputLimit === Infinity && this.maxOutput ? Math.min(this.maxOutput, remaining) : this.reserve
          const text = await send(finalPrompt, input, output, true)
          return { text, joined: false }
        } catch (error) {
          signal.throwIfAborted()
          if (this.started && error instanceof OrganizeOutputLimit) return this.joined()
          this.shrink(error, size)
        }
      }

      if (!this.batches.length) {
        if (this.round >= MAX_ROUNDS) return this.joined()
        const budget = Math.min(this.budget(this.sectionPrompt), this.budget(finalPrompt))
        if (budget < MIN_INPUT) throw new OrganizeInputLimit()
        this.batches = pack(this.parts, budget)
        this.round++
      }

      while (this.done.length < this.batches.length) {
        signal.throwIfAborted()
        const index = this.done.length
        const batch = JSON.stringify(this.batches[index])
        const cost = estimateTokens(batch)
        const prompt = this.sectionPrompt
        if (cost <= this.budget(prompt)) {
          progress({ round: this.round, current: index + 1, total: this.batches.length })
          try {
            const section = await send(prompt, batch, this.reserve, false)
            signal.throwIfAborted()
            this.done.push(section.trim())
            continue
          } catch (error) {
            signal.throwIfAborted()
            this.shrink(error, cost)
          }
        }
        // Repack only unfinished work after the provider reports a smaller limit.
        const budget = this.budget(this.sectionPrompt)
        if (budget < MIN_INPUT) throw new OrganizeInputLimit()
        const remaining = this.batches.slice(index).flat()
        this.batches = this.batches.slice(0, index).concat(pack(remaining, budget))
      }

      if (this.round === 1) this.sections = this.done
      this.parts = this.done.map(text => ({ type: 'summary', text }))
      this.batches = []
      this.done = []
      // A model that echoes its input must not cause unbounded paid requests.
      const nextSize = estimateTokens(JSON.stringify(this.parts))
      if (nextSize >= size * 0.9 && nextSize > this.budget(finalPrompt)) return this.joined()
    }
  }
}
