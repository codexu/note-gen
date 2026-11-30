import { createOpenAIClient, getAISettings, withFastAiRequestOptions } from '@/lib/ai/utils'
import { livePageLibrary } from './library'
import { MAX_PAGE_LENGTH, normalizeLivePageSource } from './program'

export const livePageExample = `root = Page([NumberCard("Markdown", counts.count)])
counts = Query("folderNoteCount", {folder: ""}, {count: 0})`

export function livePageSystemPrompt() {
  return livePageLibrary.prompt({
    preamble: 'Write one OpenUI Lang program for Almanac. Reuse the examples below and adapt their titles, choices, and vault paths. When the request mentions vault data, put the Query on its own line. A card reads the result via a dotted field, never an inline Query. Use the language of the request.',
    toolCalls: false,
    bindings: false,
    builtinFunctions: false,
    additionalRules: [
      'Output only OpenUI Lang. Start with root = Page([...]). Use at most 8 Query statements and 16 cards.',
      'For a folder count, use the folderNoteCount example exactly, changing only the title and folder. The folder argument is "" for the vault root or the exact relative folder from the request.',
      'For open tasks, use the openNoteTasks example exactly, changing only the title and path. The path must be the exact vault-relative Markdown file from the request.',
      'Keep each Query default object unchanged. Use only the two example Queries. QuestionCard takes exactly three choices. The app handles clicks.',
      'Never use Mutation, auto-refresh, state variables, or action expressions.',
    ],
    examples: [
      `root = Page([NumberCard("Project notes", counts.count)])
counts = Query("folderNoteCount", {folder: "Projects"}, {count: 0})`,
      `root = Page([TodoList("Open tasks", tasks.items)])
tasks = Query("openNoteTasks", {path: "Projects/Today.md"}, {items: []})`,
      `root = Page([QuestionCard("When to start?", ["Morning", "Afternoon", "Evening"])])`,
    ],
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
      { role: 'system', content: livePageSystemPrompt() },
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
