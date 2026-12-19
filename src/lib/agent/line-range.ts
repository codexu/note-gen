export interface LineRangeSlice {
  startLine: number
  endLine: number
  totalLines: number
  hasMore: boolean
  nextStartLine?: number
  content: string
  numberedLines: string
}

export function parseOptionalLineNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
    return value
  }
  return undefined
}

export function hasLineRangeParams(input: Record<string, unknown> | undefined): boolean {
  if (!input) return false
  return parseOptionalLineNumber(input.startLine) !== undefined
    || parseOptionalLineNumber(input.endLine) !== undefined
}

export function formatNumberedLines(
  lines: string[],
  startLine = 1,
  totalLines = startLine + lines.length - 1
): string {
  const width = String(Math.max(1, totalLines)).length
  return lines
    .map((line, index) => `${String(startLine + index).padStart(width)} | ${line}`)
    .join('\n')
}

export function sliceTextByLineRange(
  text: string,
  rawStartLine?: unknown,
  rawEndLine?: unknown
): LineRangeSlice {
  const normalized = text.replace(/\r\n/g, '\n')
  const allLines = normalized.split('\n')
  const totalLines = allLines.length
  const parsedStart = parseOptionalLineNumber(rawStartLine)
  const parsedEnd = parseOptionalLineNumber(rawEndLine)
  const startLine = parsedStart !== undefined
    ? Math.min(totalLines, Math.max(1, parsedStart))
    : 1
  const endLine = parsedEnd !== undefined
    ? Math.min(totalLines, Math.max(startLine, parsedEnd))
    : totalLines
  const sliced = allLines.slice(startLine - 1, endLine)
  const hasMore = endLine < totalLines

  return {
    startLine,
    endLine,
    totalLines,
    hasMore,
    ...(hasMore ? { nextStartLine: endLine + 1 } : {}),
    content: sliced.join('\n'),
    numberedLines: formatNumberedLines(sliced, startLine, totalLines),
  }
}
