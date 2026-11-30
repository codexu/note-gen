import { createOpenAIClient, getAISettings, withFastAiRequestOptions } from '@/lib/ai/utils'
import { livePageLibrary } from './library'
import { MAX_PAGE_LENGTH, normalizeLivePageSource } from './program'

export const livePageExample = `root = Page([NumberCard("Markdown", counts.count)])
counts = Query("folderNoteCount", {folder: ""}, {count: 0})`

function pageExamples(locale: string) {
  const labels = locale === 'zh-TW'
    ? ['閱讀筆記數', '未完成待辦數', '待辦清單', '何時安排閱讀？', '上午', '下午', '晚上', '這篇筆記的待辦']
    : locale.startsWith('zh')
      ? ['阅读笔记数', '未完成待办数', '待办清单', '何时安排阅读？', '上午', '下午', '晚上', '这篇笔记的待办']
      : ['Reading notes', 'Open task count', 'Open tasks', 'When to read?', 'Morning', 'Afternoon', 'Evening', 'Tasks in this note']
  const [notes, count, tasks, question, morning, afternoon, evening, noteTasks] = labels.map(label => JSON.stringify(label))
  return [
    `root = Page([NumberCard(${notes}, notes.count), NumberCard(${count}, tasks.count), TodoList(${tasks}, tasks.items), QuestionCard(${question}, [${morning}, ${afternoon}, ${evening}])])
notes = Query("folderNoteCount", {folder: "Reading"}, {count: 0})
tasks = Query("openVaultTasks", {}, {count: 0, items: []})`,
    `root = Page([TodoList(${noteTasks}, tasks.items)])
tasks = Query("openNoteTasks", {path: "Reading/Today.md"}, {items: []})`,
  ]
}

export function livePageSystemPrompt(locale = 'en') {
  return livePageLibrary.prompt({
    preamble: 'Write one OpenUI Lang program for Almanac. Use the samples as syntax templates. Put each Query on its own line and read its result with dotted fields. Copy the requested folder paths, note paths, question and choices exactly. Write card titles in the language of the request.',
    toolCalls: false,
    bindings: false,
    builtinFunctions: false,
    additionalRules: [
      'Output only OpenUI Lang. Start with root = Page([...]). Use at most 8 Query statements and 16 cards.',
      'folderNoteCount counts Markdown files directly in the given folder. Preserve the exact folder name, including numbers and spaces. Use "" only for the vault root.',
      'openVaultTasks takes {} and returns both count and items. Reuse the same Query result for vault-wide task counts and lists. For a single Markdown note, use openNoteTasks with its exact relative path.',
      'Keep the Query default objects as in the examples. QuestionCard takes exactly three choices. The app handles clicks.',
      'Never use Mutation, auto-refresh, state variables, or action expressions.',
    ],
    examples: pageExamples(locale),
  })
}

export interface LivePageUsage {
  input: number
  output: number
}

export async function generateLivePage(
  request: string,
  onUpdate: (source: string) => void,
  signal: AbortSignal,
  locale = 'en',
): Promise<{ source: string; usage: LivePageUsage | null } | null> {
  const config = await getAISettings()
  if (!config?.model || !config.baseURL) return null
  const hostname = new URL(config.baseURL).hostname
  if (/(^|\.)(thesys\.dev|openui\.com)$/i.test(hostname)) throw new Error('Unsupported model endpoint')

  const client = await createOpenAIClient(config)
  signal.throwIfAborted()
  const params = withFastAiRequestOptions({
    model: config.model,
    messages: [
      { role: 'system', content: livePageSystemPrompt(locale) },
      { role: 'user', content: request },
    ],
    stream: true,
  }, config)
  let source = ''
  let usage: LivePageUsage | null = null
  async function receive(includeUsage: boolean) {
    const stream = await client.chat.completions.create(includeUsage
      ? { ...params, stream_options: { include_usage: true } }
      : params, { signal })
    for await (const chunk of stream) {
      signal.throwIfAborted()
      if (chunk.usage) usage = { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens }
      const delta = chunk.choices[0]?.delta.content
      if (!delta) continue
      source += delta
      if (source.length > MAX_PAGE_LENGTH) throw new Error('Live page is too long')
      onUpdate(source)
    }
  }

  try {
    await receive(true)
  } catch (error) {
    if (source || signal.aborted || !(error instanceof Error) || !/stream_options/i.test(error.message)) throw error
    usage = null
    await receive(false)
  }

  const normalized = normalizeLivePageSource(source)
  if (!normalized) throw new Error('Empty live page')
  return { source: normalized, usage }
}
