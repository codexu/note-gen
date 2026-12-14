import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { Transform } from '@tiptap/pm/transform'
import StarterKit from '@tiptap/starter-kit'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.resolve(__dirname, '../../../../..')

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const target = path.join(srcRoot, specifier.slice(2))
      const withExt = existsSync(`${target}.ts`)
        ? `${target}.ts`
        : existsSync(`${target}.tsx`)
          ? `${target}.tsx`
          : existsSync(path.join(target, 'index.ts'))
            ? path.join(target, 'index.ts')
            : target
      return { url: pathToFileURL(withExt).href, shortCircuit: true }
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier) && context.parentURL) {
      const baseDir = path.dirname(fileURLToPath(context.parentURL))
      const target = path.resolve(baseDir, specifier)
      if (existsSync(`${target}.ts`)) {
        return { url: pathToFileURL(`${target}.ts`).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MarkdownParagraph } = await import('./markdown-paragraph.ts')
const {
  documentChanges,
  buildPreviewRange,
  assertAgentChangeLocal,
  assertAgentDocumentChangeLocal,
  buildAgentMarkdownEdit,
} = await import('./agent-markdown-edit.ts')

const extensions = [StarterKit.configure({ paragraph: false }), MarkdownParagraph]
const schema = getSchema(extensions)
const markdown = new MarkdownManager({ extensions })

function parseDoc(source) {
  return schema.nodeFromJSON(markdown.parse(source))
}

function createMockEditor(doc) {
  return {
    schema,
    markdown,
    state: { doc },
  }
}

function applyChangesToDoc(before, after, changes) {
  const tr = new Transform(before)
  for (const change of [...changes].reverse()) {
    tr.replace(change.fromA, change.toA, after.slice(change.fromB, change.toB))
  }
  tr.doc.check()
  return tr.doc
}

test('keeps short unchanged headings separate between edited sections when block count changes (#1384)', () => {
  const beforeMd = [
    '# 笔记标题',
    '',
    '第一段需要整理一下，原来写得比较零散。',
    '',
    '## 背景',
    '',
    '这一段原文应该原样保留，不要被算进替换范围。',
    '',
    '## 结论',
    '',
    '最后一段需要补充总结内容。',
  ].join('\n')

  const afterMd = [
    '# 笔记标题',
    '',
    '第一段整理后的表述更加清晰。',
    '',
    '补充一个新段落说明细节。',
    '',
    '## 背景',
    '',
    '这一段原文应该原样保留，不要被算进替换范围。',
    '',
    '## 结论',
    '',
    '最后一段补充了完整总结内容。',
  ].join('\n')

  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)

  const changes = documentChanges(before, after)
  assert.ok(changes.length >= 2, `expected separate changes, got ${changes.length}`)
  assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)

  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
    const edited = buildAgentMarkdownEdit(createMockEditor(before), beforeMd, afterMd, before)
    assert.equal(edited.eq(after), true)
  })
})

test('separates multi-section note organization edits separated by short headings without false-positive rejection (#1384)', () => {
  const beforeMd = [
    '# 项目复盘',
    '',
    '开场说明旧版本。',
    '',
    '## 目标',
    '',
    '保持这一段完全不变。',
    '',
    '## 进展',
    '',
    '旧进展描述。',
    '',
    '## 风险',
    '',
    '旧风险描述。',
    '',
    '## 备注',
    '',
    '底部保留原文。',
  ].join('\n')

  const afterMd = [
    '# 项目复盘',
    '',
    '开场说明已整理优化。',
    '',
    '## 目标',
    '',
    '保持这一段完全不变。',
    '',
    '## 进展',
    '',
    '- 新进展项一',
    '- 新进展项二',
    '',
    '## 风险',
    '',
    '新风险描述与缓解措施。',
    '',
    '## 备注',
    '',
    '底部保留原文。',
  ].join('\n')

  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)

  const changes = documentChanges(before, after)
  assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)
  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
    const edited = buildAgentMarkdownEdit(createMockEditor(before), beforeMd, afterMd, before)
    assert.equal(edited.eq(after), true)
  })
})

test('allows wrapping multiple unchanged paragraphs into a bullet list or blockquote during reorganization (#1384)', () => {
  const beforeMd = [
    '# 清单',
    '',
    '第一条待办内容',
    '',
    '第二条待办内容',
    '',
    '结尾说明保持不变。',
  ].join('\n')

  const afterListMd = [
    '# 清单',
    '',
    '- 第一条待办内容',
    '- 第二条待办内容',
    '',
    '结尾说明保持不变。',
  ].join('\n')

  const afterQuoteMd = [
    '# 清单',
    '',
    '> 第一条待办内容',
    '>',
    '> 第二条待办内容',
    '',
    '结尾说明保持不变。',
  ].join('\n')

  const before = parseDoc(beforeMd)
  for (const targetMd of [afterListMd, afterQuoteMd]) {
    const after = parseDoc(targetMd)
    const changes = documentChanges(before, after)
    assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)
    assert.doesNotThrow(() => {
      assertAgentDocumentChangeLocal(before, after)
      for (const change of changes) {
        assertAgentChangeLocal(before, after, buildPreviewRange(before, after, change))
      }
      const edited = buildAgentMarkdownEdit(createMockEditor(before), beforeMd, targetMd, before)
      assert.equal(edited.eq(after), true)
    })
  }
})

test('allows converting a multi-item bullet list into an ordered list (#1384)', () => {
  const beforeMd = [
    '# 步骤',
    '',
    '- 准备环境',
    '- 执行构建',
    '- 验证输出',
    '',
    '完成。',
  ].join('\n')

  const afterMd = [
    '# 步骤',
    '',
    '1. 准备环境',
    '2. 执行构建',
    '3. 验证输出',
    '',
    '完成。',
  ].join('\n')

  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)
  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
    const edited = buildAgentMarkdownEdit(createMockEditor(before), beforeMd, afterMd, before)
    assert.equal(edited.eq(after), true)
  })
})

test('keeps unchanged list items out of changes when editing and inserting items in a list (#1384)', () => {
  const beforeMd = [
    '# 列表',
    '',
    '- 第一项旧',
    '- 短项',
    '- 第三项旧',
    '',
    '尾注',
  ].join('\n')

  const afterMd = [
    '# 列表',
    '',
    '- 第一项新',
    '- 短项',
    '- 第三项新',
    '- 第四项新增',
    '',
    '尾注',
  ].join('\n')

  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)
  const changes = documentChanges(before, after)
  assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)
  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
  })
})

test('allows reordering paragraphs within a note while preserving unchanged blocks (#1384)', () => {
  const beforeMd = [
    '# 标题',
    '',
    '段落甲',
    '',
    '段落乙',
    '',
    '结尾',
  ].join('\n')

  const afterMd = [
    '# 标题',
    '',
    '段落乙',
    '',
    '段落甲',
    '',
    '结尾',
  ].join('\n')

  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)
  const changes = documentChanges(before, after)
  assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)
  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
  })
})

test('still rejects a genuinely whole-document unrelated replacement of a multi-block note', () => {
  const before = parseDoc('# 原标题\n\n第一段旧内容。\n\n第二段旧内容。')
  const after = parseDoc('完全无关的新文本一。\n\n完全无关的新文本二。')

  assert.throws(
    () => assertAgentDocumentChangeLocal(before, after),
    /替换整个文档/
  )
})

test('allows whole-document structural reformat that preserves existing paragraphs into a list', () => {
  const beforeMd = '第一条要点\n\n第二条要点'
  const afterMd = '- 第一条要点\n- 第二条要点'
  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)

  const changes = documentChanges(before, after)
  assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)
  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
    const edited = buildAgentMarkdownEdit(createMockEditor(before), beforeMd, afterMd, before)
    assert.equal(edited.eq(after), true)
  })
})

test('still rejects an oversized replacement range containing an unchanged direct sibling block', () => {
  const before = parseDoc('# 标题\n\n第一段旧\n\n保留的中间段\n\n第三段旧\n\n结尾')
  const after = parseDoc('# 标题\n\n第一段新\n\n保留的中间段\n\n第三段新\n\n结尾')

  // Simulate an oversized manual range covering children 1..3 (including the unchanged middle block).
  const firstChildEnd = before.child(0).nodeSize
  const lastChildStart = before.content.size - before.child(before.childCount - 1).nodeSize
  const afterFirstChildEnd = after.child(0).nodeSize
  const afterLastChildStart = after.content.size - after.child(after.childCount - 1).nodeSize

  assert.throws(
    () => assertAgentChangeLocal(before, after, {
      fromA: firstChildEnd,
      toA: lastChildStart,
      fromB: afterFirstChildEnd,
      toB: afterLastChildStart,
      inline: false,
      depth: 0,
    }),
    /局部修改扩大到了未修改的内容/
  )
})

test('organizes a 34-line multi-section note keeping most paragraphs intact and rebasing cleanly over live doc', () => {
  const beforeMd = [
    '# 季度复盘笔记',
    '',
    '## 一、背景',
    '',
    '本季度主要推进知识库检索与编辑体验优化。',
    '',
    '原始记录比较零散，需要梳理重点。',
    '',
    '## 二、完成项',
    '',
    '完成本地全文索引升级。',
    '',
    '完成同步状态提示优化。',
    '',
    '## 三、关键标注',
    '',
    '这里保留一段不需要改动的重点说明。',
    '',
    '## 四、问题清单',
    '',
    '- 导出耗时偏长',
    '- 移动端同步偶发超时',
    '- 快捷键冲突',
    '',
    '## 五、下阶段计划',
    '',
    '继续跟进稳定性指标。',
    '',
    '补充回归测试用例。',
    '',
    '---',
    '',
    '## 六、附录',
    '',
    '历史参考链接保持原样。',
  ].join('\n')

  const afterMd = [
    '# 季度复盘笔记',
    '',
    '## 一、背景',
    '',
    '本季度主要推进知识库检索与编辑体验优化。',
    '',
    '本文按完成项、问题与后续计划重新梳理重点。',
    '',
    '## 二、完成项',
    '',
    '- 完成本地全文索引升级。',
    '- 完成同步状态提示优化。',
    '',
    '## 三、关键标注',
    '',
    '这里保留一段不需要改动的重点说明。',
    '',
    '## 四、问题清单',
    '',
    '1. 导出耗时偏长',
    '2. 移动端同步偶发超时',
    '3. 快捷键冲突',
    '',
    '## 五、下阶段计划',
    '',
    '继续跟进稳定性指标。',
    '',
    '补充回归测试用例并纳入发布前检查。',
    '',
    '---',
    '',
    '## 六、附录',
    '',
    '历史参考链接保持原样。',
  ].join('\n')

  const before = parseDoc(beforeMd)
  const after = parseDoc(afterMd)
  const changes = documentChanges(before, after)

  assert.ok(changes.length >= 4, `expected at least 4 localized changes, got ${changes.length}`)
  assert.equal(applyChangesToDoc(before, after, changes).eq(after), true)
  assert.doesNotThrow(() => {
    assertAgentDocumentChangeLocal(before, after)
    for (const change of changes) {
      assertAgentChangeLocal(before, after, buildPreviewRange(before, after, change))
    }
    const edited = buildAgentMarkdownEdit(createMockEditor(before), beforeMd, afterMd, before)
    assert.equal(edited.eq(after), true)
  })
})

test('does not overlap untouched blocks with live serialization differences during rebase', () => {
  const originalMd = [
    '# 标题',
    '',
    '第一段旧内容',
    '',
    '未修改的中间段落',
    '',
    '结尾旧内容',
  ].join('\n')

  const modifiedMd = [
    '# 标题',
    '',
    '第一段新内容',
    '',
    '新增一段说明',
    '',
    '未修改的中间段落',
    '',
    '结尾新内容',
  ].join('\n')

  // Simulate a live doc whose untouched middle block serialized slightly differently
  const currentDoc = parseDoc([
    '# 标题',
    '',
    '第一段旧内容',
    '',
    '**未修改的中间段落**',
    '',
    '结尾旧内容',
  ].join('\n'))

  const expectedLiveDoc = parseDoc([
    '# 标题',
    '',
    '第一段新内容',
    '',
    '新增一段说明',
    '',
    '**未修改的中间段落**',
    '',
    '结尾新内容',
  ].join('\n'))

  const rebased = buildAgentMarkdownEdit(createMockEditor(currentDoc), originalMd, modifiedMd, currentDoc)
  assert.equal(rebased.eq(expectedLiveDoc), true)
})
