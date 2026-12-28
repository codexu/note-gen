export const DEFAULT_RECENT_TOOL_RESULT_TOKENS = 4000
export const DEFAULT_OLD_TOOL_RESULT_TOKENS = 700

const MIN_RECENT_TOOL_RESULT_TOKENS = 2000
const MAX_RECENT_TOOL_RESULT_TOKENS = 12000
const MIN_OLD_TOOL_RESULT_TOKENS = 400
const MAX_OLD_TOOL_RESULT_TOKENS = 2000
const MAX_CHANGE_SNAPSHOT_TOKENS = 200
const TOKEN_WEIGHT_SCALE = 12

const DOCUMENT_TEXT_FIELDS = ['numberedLines', 'content', 'markdown', 'text'] as const
const PRESERVED_SCALAR_DATA_KEYS = [
  'filePath',
  'version',
  'totalLines',
  'startLine',
  'endLine',
  'hasMore',
  'nextStartLine',
  'omittedLines',
  'charCount',
  'wordCount',
  'source',
  'truncated',
] as const

export interface ToolResultCompactionBudget {
  recentMaxTokens: number
  oldMaxTokens: number
}

export interface CompactToolResultOutput {
  content: string
  compacted: boolean
  truncated: boolean
}

export type TokenEstimator = (text: string) => number

export function estimateTokenCount(text: string): number {
  if (!text) return 0
  const firstChinese = text.search(/[\u4e00-\u9fa5]/)
  if (firstChinese < 0) return Math.ceil((text.length * 3) / TOKEN_WEIGHT_SCALE)
  let weight = firstChinese * 3
  for (let i = firstChinese; i < text.length; i++) {
    const code = text.charCodeAt(i)
    weight += code >= 0x4e00 && code <= 0x9fa5 ? 8 : 3
  }
  return Math.ceil(weight / TOKEN_WEIGHT_SCALE)
}

export function resolveToolResultTokenBudget(contextWindow?: number): ToolResultCompactionBudget {
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return {
      recentMaxTokens: DEFAULT_RECENT_TOOL_RESULT_TOKENS,
      oldMaxTokens: DEFAULT_OLD_TOOL_RESULT_TOKENS,
    }
  }

  const recentMaxTokens = Math.min(
    MAX_RECENT_TOOL_RESULT_TOKENS,
    Math.max(MIN_RECENT_TOOL_RESULT_TOKENS, Math.floor(contextWindow * 0.25))
  )
  const oldMaxTokens = Math.min(
    MAX_OLD_TOOL_RESULT_TOKENS,
    Math.max(MIN_OLD_TOOL_RESULT_TOKENS, Math.floor(recentMaxTokens * 0.18))
  )

  return { recentMaxTokens, oldMaxTokens }
}

export function willCompactToolResult(
  content: string,
  maxTokens: number,
  tokenEstimator: TokenEstimator = estimateTokenCount
): boolean {
  return tokenEstimator(content) > maxTokens
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function trimStringToTokens(
  text: string,
  maxTokens: number,
  tokenEstimator: TokenEstimator
): string {
  if (maxTokens <= 0) return ''
  if (tokenEstimator(text) <= maxTokens) return text

  const suffix = '…'
  const targetTokens = Math.max(1, maxTokens - tokenEstimator(suffix))
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (tokenEstimator(text.slice(0, mid)) <= targetTokens) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}${suffix}` : ''
}

function compactPlainText(
  content: string,
  maxTokens: number,
  toolCallId: string | undefined,
  tokenEstimator: TokenEstimator
): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const sourceLabel = toolCallId || 'tool'
  const markerReserve = tokenEstimator(`\n[tool result pruned: source=${sourceLabel}; ${lines.length} lines omitted]\n`)
  const bodyBudget = Math.max(16, maxTokens - markerReserve)
  const headBudget = Math.max(8, Math.floor(bodyBudget * 0.7))
  const tailBudget = Math.max(0, bodyBudget - headBudget)

  const headLines: string[] = []
  let headUsed = 0
  for (let i = 0; i < lines.length; i++) {
    const lineTokens = tokenEstimator(lines[i]) + (headLines.length > 0 ? 1 : 0)
    if (headLines.length > 0 && headUsed + lineTokens > headBudget) break
    if (headLines.length === 0 && lineTokens > headBudget) {
      headLines.push(trimStringToTokens(lines[i], headBudget, tokenEstimator))
      headUsed = headBudget
      break
    }
    headLines.push(lines[i])
    headUsed += lineTokens
  }

  const tailLines: string[] = []
  let tailUsed = 0
  for (let i = lines.length - 1; i >= headLines.length; i--) {
    const lineTokens = tokenEstimator(lines[i]) + (tailLines.length > 0 ? 1 : 0)
    if (tailUsed + lineTokens > tailBudget) break
    tailLines.unshift(lines[i])
    tailUsed += lineTokens
  }

  const omittedLines = Math.max(0, lines.length - headLines.length - tailLines.length)
  const marker = `[tool result pruned: source=${sourceLabel}; ${omittedLines} lines omitted]`
  const assembled = tailLines.length > 0
    ? [...headLines, '', marker, '', ...tailLines].join('\n')
    : [...headLines, '', marker].join('\n')

  return tokenEstimator(assembled) <= maxTokens
    ? assembled
    : trimStringToTokens(assembled, maxTokens, tokenEstimator)
}

function stripSameSourceRedundancy(
  payload: Record<string, unknown>,
  tokenEstimator: TokenEstimator
): string[] {
  const strippedFields: string[] = []

  if (isRecord(payload.data)) {
    const data = payload.data
    if (typeof data.numberedLines === 'string' && typeof data.markdown === 'string') {
      delete data.markdown
      strippedFields.push('data.markdown')
    }
    if (
      typeof data.text === 'string' &&
      (typeof data.numberedLines === 'string' || typeof data.markdown === 'string' || typeof data.content === 'string')
    ) {
      delete data.text
      strippedFields.push('data.text')
    }
  }

  if (Array.isArray(payload.changes)) {
    let compactedChanges = false
    for (const item of payload.changes) {
      if (!isRecord(item)) continue
      if (typeof item.before === 'string' && tokenEstimator(item.before) > MAX_CHANGE_SNAPSHOT_TOKENS) {
        const originalLength = item.before.length
        item.before = trimStringToTokens(item.before, MAX_CHANGE_SNAPSHOT_TOKENS, tokenEstimator)
        item.beforeChars = originalLength
        item.beforeTruncated = true
        compactedChanges = true
      }
      if (typeof item.after === 'string' && tokenEstimator(item.after) > MAX_CHANGE_SNAPSHOT_TOKENS) {
        const originalLength = item.after.length
        item.after = trimStringToTokens(item.after, MAX_CHANGE_SNAPSHOT_TOKENS, tokenEstimator)
        item.afterChars = originalLength
        item.afterTruncated = true
        compactedChanges = true
      }
    }
    if (compactedChanges) {
      strippedFields.push('changes')
    }
  }

  return strippedFields
}

function detectFirstLineNumber(lines: string[], explicitStartLine: unknown): number {
  if (typeof explicitStartLine === 'number' && Number.isInteger(explicitStartLine) && explicitStartLine >= 1) {
    return explicitStartLine
  }
  const firstLine = lines[0] || ''
  const match = firstLine.match(/^\s*(\d+)\s*\|/)
  if (match) {
    const parsed = Number.parseInt(match[1], 10)
    if (Number.isInteger(parsed) && parsed >= 1) return parsed
  }
  return 1
}

function truncateDocumentFieldInPlace(
  payload: Record<string, unknown>,
  maxTokens: number,
  originalTokens: number,
  toolCallId: string | undefined,
  strippedFields: string[],
  tokenEstimator: TokenEstimator
): boolean {
  if (!isRecord(payload.data)) return false
  const data = payload.data

  const targetKey = DOCUMENT_TEXT_FIELDS.find(
    (key) => typeof data[key] === 'string' && (data[key] as string).length > 0
  )
  if (!targetKey) return false

  const rawText = data[targetKey] as string
  const lines = rawText.replace(/\r\n/g, '\n').split('\n')
  const baseStartLine = detectFirstLineNumber(lines, data.startLine)
  const docTotalLines = typeof data.totalLines === 'number' && Number.isInteger(data.totalLines) && data.totalLines >= baseStartLine + lines.length - 1
    ? data.totalLines
    : baseStartLine + lines.length - 1

  const skeletonData: Record<string, unknown> = {
    ...data,
    [targetKey]: '',
    truncated: true,
    startLine: baseStartLine,
    endLine: docTotalLines,
    totalLines: docTotalLines,
    hasMore: true,
    nextStartLine: docTotalLines,
    omittedLines: lines.length,
  }
  const sampleRecoveryHint = `Call editor_get_state or note_read_file with startLine=${docTotalLines} and endLine=${docTotalLines} to read the remaining lines.`
  const skeletonPayload: Record<string, unknown> = {
    ...payload,
    data: skeletonData,
    _compacted: {
      pruned: true,
      ...(toolCallId ? { source: toolCallId } : {}),
      originalTokens,
      maxTokens,
      ...(strippedFields.length > 0 ? { strippedFields } : {}),
      truncatedField: `data.${targetKey}`,
      shownLineRange: { startLine: baseStartLine, endLine: docTotalLines },
      totalLines: docTotalLines,
      nextStartLine: docTotalLines,
      recoveryHint: sampleRecoveryHint,
    },
  }

  const overheadTokens = tokenEstimator(JSON.stringify(skeletonPayload)) + 24
  const fieldBudget = maxTokens - overheadTokens
  if (fieldBudget <= 0) {
    data[targetKey] = ''
    data.truncated = true
    data.startLine = baseStartLine
    delete data.endLine
    data.totalLines = docTotalLines
    data.hasMore = lines.length > 0
    data.omittedLines = lines.length
    data.nextStartLine = baseStartLine
    payload._compacted = {
      pruned: true,
      ...(toolCallId ? { source: toolCallId } : {}),
      originalTokens,
      maxTokens,
      ...(strippedFields.length > 0 ? { strippedFields } : {}),
      truncatedField: `data.${targetKey}`,
      totalLines: docTotalLines,
      nextStartLine: baseStartLine,
      recoveryHint: `Call editor_get_state or note_read_file with startLine=${baseStartLine} and endLine=${Math.min(docTotalLines, baseStartLine + 99)} to read in chunks.`,
    }
    return true
  }

  const keptLines: string[] = []
  let usedTokens = 0
  let lineWasClipped = false

  for (let i = 0; i < lines.length; i++) {
    const encodedLine = JSON.stringify(lines[i]).slice(1, -1)
    const lineTokens = tokenEstimator(encodedLine) + (keptLines.length > 0 ? 1 : 0)
    if (keptLines.length > 0 && usedTokens + lineTokens > fieldBudget) {
      break
    }
    if (keptLines.length === 0 && lineTokens > fieldBudget) {
      keptLines.push(trimStringToTokens(lines[i], fieldBudget, tokenEstimator))
      usedTokens = fieldBudget
      lineWasClipped = true
      break
    }
    keptLines.push(lines[i])
    usedTokens += lineTokens
  }

  const keptCount = Math.max(1, keptLines.length)
  const shownStartLine = baseStartLine
  const shownEndLine = baseStartLine + keptCount - 1
  const omittedLines = Math.max(0, lines.length - keptCount)
  const hasMore = shownEndLine < docTotalLines
  const nextStartLine = hasMore ? shownEndLine + 1 : undefined

  if (omittedLines === 0 && !lineWasClipped) {
    return false
  }

  data[targetKey] = keptLines.join('\n')
  data.truncated = true
  data.startLine = shownStartLine
  data.endLine = shownEndLine
  data.totalLines = docTotalLines
  data.hasMore = hasMore
  data.omittedLines = omittedLines
  if (nextStartLine !== undefined) {
    data.nextStartLine = nextStartLine
  } else {
    delete data.nextStartLine
  }

  const suggestedChunk = Math.max(50, keptCount)
  payload._compacted = {
    pruned: true,
    ...(toolCallId ? { source: toolCallId } : {}),
    originalTokens,
    maxTokens,
    ...(strippedFields.length > 0 ? { strippedFields } : {}),
    truncatedField: `data.${targetKey}`,
    shownLineRange: { startLine: shownStartLine, endLine: shownEndLine },
    totalLines: docTotalLines,
    ...(nextStartLine !== undefined
      ? {
          nextStartLine,
          recoveryHint: `Call editor_get_state or note_read_file with startLine=${nextStartLine} and endLine=${Math.min(docTotalLines, nextStartLine + suggestedChunk - 1)} to read the remaining lines.`,
        }
      : {}),
  }

  return true
}

function shrinkStructuredValue(
  value: unknown,
  maxStringTokens: number,
  maxArrayItems: number,
  tokenEstimator: TokenEstimator,
  depth = 0
): unknown {
  if (typeof value === 'string') {
    return tokenEstimator(value) > maxStringTokens
      ? trimStringToTokens(value, maxStringTokens, tokenEstimator)
      : value
  }
  if (Array.isArray(value)) {
    if (depth >= 4) {
      return { truncated: true, itemCount: value.length }
    }
    const sliced = value
      .slice(0, maxArrayItems)
      .map((item) => shrinkStructuredValue(item, maxStringTokens, maxArrayItems, tokenEstimator, depth + 1))
    if (value.length > maxArrayItems) {
      sliced.push({ _omittedItems: value.length - maxArrayItems })
    }
    return sliced
  }
  if (isRecord(value)) {
    if (depth >= 4) {
      return { truncated: true, keys: Object.keys(value).slice(0, 12) }
    }
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      next[k] = shrinkStructuredValue(v, maxStringTokens, maxArrayItems, tokenEstimator, depth + 1)
    }
    return next
  }
  return value
}

function buildMinimalValidEnvelope(
  payload: Record<string, unknown>,
  maxTokens: number,
  originalTokens: number,
  toolCallId: string | undefined,
  strippedFields: string[],
  tokenEstimator: TokenEstimator
): string {
  const minimalData: Record<string, unknown> = { truncated: true }
  if (isRecord(payload.data)) {
    for (const key of PRESERVED_SCALAR_DATA_KEYS) {
      const value = payload.data[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        minimalData[key] = value
      }
    }
    if (typeof minimalData.totalLines === 'number' && typeof minimalData.nextStartLine !== 'number') {
      const start = typeof minimalData.startLine === 'number' ? minimalData.startLine : 1
      if (start <= minimalData.totalLines) {
        minimalData.nextStartLine = start
      }
    }
  }

  const envelope: Record<string, unknown> = {
    ...(typeof payload.ok === 'boolean' ? { ok: payload.ok } : {}),
    ...(typeof payload.error === 'string' ? { error: trimStringToTokens(payload.error, 80, tokenEstimator) } : {}),
    ...(typeof payload.message === 'string'
      ? { message: trimStringToTokens(payload.message, Math.min(120, Math.max(24, Math.floor(maxTokens * 0.25))), tokenEstimator) }
      : {}),
    data: minimalData,
    _compacted: {
      pruned: true,
      ...(toolCallId ? { source: toolCallId } : {}),
      originalTokens,
      maxTokens,
      ...(strippedFields.length > 0 ? { strippedFields } : {}),
    },
  }

  let serialized = JSON.stringify(envelope)
  if (tokenEstimator(serialized) <= maxTokens) {
    return serialized
  }

  delete envelope.message
  serialized = JSON.stringify(envelope)
  return serialized
}

export function compactToolResultContent(
  content: string,
  maxTokens: number,
  toolCallId?: string,
  tokenEstimator: TokenEstimator = estimateTokenCount
): CompactToolResultOutput {
  const originalTokens = tokenEstimator(content)
  if (originalTokens <= maxTokens) {
    return { content, compacted: false, truncated: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return {
      content: compactPlainText(content, maxTokens, toolCallId, tokenEstimator),
      compacted: true,
      truncated: true,
    }
  }

  if (!isRecord(parsed)) {
    return {
      content: compactPlainText(content, maxTokens, toolCallId, tokenEstimator),
      compacted: true,
      truncated: true,
    }
  }

  const payload = parsed
  const strippedFields = stripSameSourceRedundancy(payload, tokenEstimator)

  let serialized = JSON.stringify(payload)
  if (tokenEstimator(serialized) <= maxTokens) {
    if (strippedFields.length > 0) {
      const withMeta = {
        ...payload,
        _compacted: {
          strippedFields,
          originalTokens,
          maxTokens,
        },
      }
      const withMetaSerialized = JSON.stringify(withMeta)
      if (tokenEstimator(withMetaSerialized) <= maxTokens) {
        return { content: withMetaSerialized, compacted: true, truncated: false }
      }
    }
    return { content: serialized, compacted: true, truncated: false }
  }

  truncateDocumentFieldInPlace(
    payload,
    maxTokens,
    originalTokens,
    toolCallId,
    strippedFields,
    tokenEstimator
  )
  serialized = JSON.stringify(payload)
  if (tokenEstimator(serialized) <= maxTokens) {
    return { content: serialized, compacted: true, truncated: true }
  }

  for (const [maxStringTokens, maxArrayItems] of [
    [Math.max(80, Math.floor(maxTokens * 0.25)), 20],
    [Math.max(40, Math.floor(maxTokens * 0.12)), 8],
    [24, 3],
  ] as const) {
    if (payload.data !== undefined) {
      payload.data = shrinkStructuredValue(payload.data, maxStringTokens, maxArrayItems, tokenEstimator)
    }
    if (typeof payload.message === 'string' && tokenEstimator(payload.message) > maxStringTokens) {
      payload.message = trimStringToTokens(payload.message, maxStringTokens, tokenEstimator)
    }
    payload._compacted = {
      ...(isRecord(payload._compacted) ? payload._compacted : {}),
      pruned: true,
      ...(toolCallId ? { source: toolCallId } : {}),
      originalTokens,
      maxTokens,
      ...(strippedFields.length > 0 ? { strippedFields } : {}),
    }
    serialized = JSON.stringify(payload)
    if (tokenEstimator(serialized) <= maxTokens) {
      return { content: serialized, compacted: true, truncated: true }
    }
  }

  return {
    content: buildMinimalValidEnvelope(payload, maxTokens, originalTokens, toolCallId, strippedFields, tokenEstimator),
    compacted: true,
    truncated: true,
  }
}
