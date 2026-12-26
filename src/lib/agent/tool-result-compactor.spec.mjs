import test from 'node:test'
import assert from 'node:assert/strict'

import {
  formatNumberedLines,
  parseOptionalLineNumber,
  sliceTextByLineRange,
} from './line-range.ts'
import {
  compactToolResultContent,
  estimateTokenCount,
  resolveToolResultTokenBudget,
  willCompactToolResult,
} from './tool-result-compactor.ts'

function buildChineseNote(lineCount) {
  const lines = []
  for (let i = 1; i <= lineCount; i++) {
    lines.push(`第${i}行：这是用于验证大文档上下文裁剪与分页恢复逻辑的测试正文内容。`)
  }
  return lines.join('\n')
}

test('preserves valid JSON and recovers middle lines for a 1195-line Chinese editor_get_state payload', () => {
  const markdown = buildChineseNote(1195)
  const lines = markdown.split('\n')
  const numberedLines = formatNumberedLines(lines, 1, lines.length)
  const rawPayload = JSON.stringify({
    ok: true,
    message: `编辑器内容：${markdown.slice(0, 50)}... (1195 字，1195 行, v14)`,
    data: {
      markdown,
      text: markdown,
      wordCount: 1195,
      charCount: markdown.length,
      totalLines: 1195,
      numberedLines,
      version: 14,
    },
  })

  const budget = resolveToolResultTokenBudget(16_384)
  assert.equal(willCompactToolResult(rawPayload, budget.recentMaxTokens), true)

  const result = compactToolResultContent(rawPayload, budget.recentMaxTokens, 'call_1340')
  assert.equal(result.compacted, true)
  assert.equal(result.truncated, true)
  assert.ok(
    estimateTokenCount(result.content) <= budget.recentMaxTokens,
    `expected ${estimateTokenCount(result.content)} <= ${budget.recentMaxTokens}`
  )

  const parsed = JSON.parse(result.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.data.version, 14)
  assert.equal(parsed.data.totalLines, 1195)
  assert.equal(parsed.data.charCount, markdown.length)
  assert.equal(parsed.data.markdown, undefined)
  assert.equal(parsed.data.text, undefined)
  assert.equal(parsed.data.truncated, true)
  assert.equal(parsed.data.hasMore, true)
  assert.equal(parsed.data.startLine, 1)
  assert.ok(parsed.data.endLine >= 1 && parsed.data.endLine < 1195)
  assert.equal(parsed.data.nextStartLine, parsed.data.endLine + 1)
  assert.ok(parsed._compacted?.strippedFields?.includes('data.markdown'))
  assert.ok(parsed._compacted?.strippedFields?.includes('data.text'))
  assert.equal(parsed._compacted?.nextStartLine, parsed.data.nextStartLine)
  assert.ok(typeof parsed._compacted?.recoveryHint === 'string' && parsed._compacted.recoveryHint.includes('startLine='))

  // Recover the middle of the note via line-range pagination
  const middle = sliceTextByLineRange(markdown, 550, 650)
  assert.equal(middle.startLine, 550)
  assert.equal(middle.endLine, 650)
  assert.equal(middle.totalLines, 1195)
  assert.equal(middle.hasMore, true)
  assert.equal(middle.nextStartLine, 651)
  assert.ok(middle.numberedLines.includes(' 550 | 第550行：'))
  assert.ok(middle.numberedLines.includes(' 650 | 第650行：'))
  assert.equal(middle.numberedLines.split('\n').length, 101)
})

test('strips redundant markdown/text losslessly when numberedLines alone fits in token budget', () => {
  const markdown = buildChineseNote(100)
  const lines = markdown.split('\n')
  const numberedLines = formatNumberedLines(lines, 1, lines.length)
  const rawPayload = JSON.stringify({
    ok: true,
    message: '编辑器内容 (100 行, v3)',
    data: {
      markdown,
      text: markdown,
      wordCount: 100,
      charCount: markdown.length,
      totalLines: 100,
      numberedLines,
      version: 3,
    },
  })

  const fullTokens = estimateTokenCount(rawPayload)
  const numberedOnlyTokens = estimateTokenCount(numberedLines)
  const maxTokens = Math.min(fullTokens - 100, numberedOnlyTokens + 400)
  assert.ok(fullTokens > maxTokens)

  const result = compactToolResultContent(rawPayload, maxTokens, 'call_lossless')
  assert.equal(result.compacted, true)
  assert.equal(result.truncated, false)
  const parsed = JSON.parse(result.content)
  assert.equal(parsed.data.markdown, undefined)
  assert.equal(parsed.data.text, undefined)
  assert.equal(parsed.data.truncated, undefined)
  assert.equal(parsed.data.numberedLines, numberedLines)
  assert.ok(estimateTokenCount(result.content) <= maxTokens)
})

test('compacts oversized changes[].before and changes[].after snapshots while keeping valid JSON', () => {
  const bigBefore = buildChineseNote(400)
  const bigAfter = `${bigBefore}\n新增的一行内容`
  const rawPayload = JSON.stringify({
    ok: true,
    message: '成功替换 10 个字符',
    data: { version: 15, insertedLength: 10 },
    changes: [
      {
        id: 'chg-1',
        type: 'editor',
        target: 'notes/long.md',
        before: bigBefore,
        after: bigAfter,
        reversible: true,
        summary: '编辑器内容已更新',
      },
    ],
  })

  const result = compactToolResultContent(rawPayload, 2000, 'call_write')
  assert.equal(result.compacted, true)
  assert.ok(estimateTokenCount(result.content) <= 2000)

  const parsed = JSON.parse(result.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.data.version, 15)
  assert.equal(parsed.changes[0].target, 'notes/long.md')
  assert.equal(parsed.changes[0].beforeTruncated, true)
  assert.equal(parsed.changes[0].afterTruncated, true)
  assert.equal(parsed.changes[0].beforeChars, bigBefore.length)
  assert.equal(parsed.changes[0].afterChars, bigAfter.length)
})

test('keeps valid JSON even under tight old-turn token budgets and scales budget by contextWindow', () => {
  const smallBudget = resolveToolResultTokenBudget(16_384)
  const largeBudget = resolveToolResultTokenBudget(128_000)
  assert.ok(largeBudget.recentMaxTokens > smallBudget.recentMaxTokens)
  assert.ok(smallBudget.oldMaxTokens < smallBudget.recentMaxTokens)

  const markdown = buildChineseNote(800)
  const rawPayload = JSON.stringify({
    ok: true,
    message: '读取文件成功',
    data: {
      filePath: 'docs/manual.md',
      content: markdown,
      totalLines: 800,
      startLine: 1,
      endLine: 800,
    },
  })

  const result = compactToolResultContent(rawPayload, smallBudget.oldMaxTokens, 'call_old')
  assert.equal(result.compacted, true)
  assert.ok(estimateTokenCount(result.content) <= smallBudget.oldMaxTokens)

  const parsed = JSON.parse(result.content)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.data.filePath, 'docs/manual.md')
  assert.equal(parsed.data.totalLines, 800)
  assert.equal(parsed.data.truncated, true)
  assert.ok(typeof parsed.data.nextStartLine === 'number' && parsed.data.nextStartLine >= 2)
})

test('compacts non-JSON plain text tool results cleanly by token budget', () => {
  const plainText = buildChineseNote(500)
  const result = compactToolResultContent(plainText, 800, 'call_plain')
  assert.equal(result.compacted, true)
  assert.ok(estimateTokenCount(result.content) <= 800)
  assert.ok(result.content.includes('[tool result pruned: source=call_plain;'))
})

test('sliceTextByLineRange handles CRLF, defaults, bounds clamping, and optional line parsing', () => {
  assert.equal(parseOptionalLineNumber(1), 1)
  assert.equal(parseOptionalLineNumber(0), undefined)
  assert.equal(parseOptionalLineNumber(-3), undefined)
  assert.equal(parseOptionalLineNumber(1.5), undefined)
  assert.equal(parseOptionalLineNumber('2'), undefined)

  const full = sliceTextByLineRange('alpha\r\nbeta\r\ngamma')
  assert.equal(full.startLine, 1)
  assert.equal(full.endLine, 3)
  assert.equal(full.totalLines, 3)
  assert.equal(full.hasMore, false)
  assert.equal(full.nextStartLine, undefined)
  assert.equal(full.content, 'alpha\nbeta\ngamma')
  assert.equal(full.numberedLines, '1 | alpha\n2 | beta\n3 | gamma')

  const clamped = sliceTextByLineRange('a\nb\nc', 2, 99)
  assert.equal(clamped.startLine, 2)
  assert.equal(clamped.endLine, 3)
  assert.equal(clamped.hasMore, false)
  assert.equal(clamped.content, 'b\nc')

  const reversed = sliceTextByLineRange('a\nb\nc', 3, 1)
  assert.equal(reversed.startLine, 3)
  assert.equal(reversed.endLine, 3)
  assert.equal(reversed.content, 'c')
})
