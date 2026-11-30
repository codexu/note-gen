import { buildMessage, createParser, parseMessage } from './openui-local'
import { livePageLibrary } from './library'

export const MAX_PAGE_LENGTH = 16_384
export const QUERY_NAMES = ['folderNoteCount', 'openNoteTasks', 'openVaultTasks'] as const
const schema = livePageLibrary.toJSONSchema()

export function normalizeLivePageSource(source: string) {
  return source.trim().replace(/^```(?:openui(?:-lang)?)?\s*\n([\s\S]*?)\n```$/i, '$1').trim()
}

export function validateLivePage(source: string): string | null {
  if (!source || source.length > MAX_PAGE_LENGTH) return 'invalid-length'
  if (source.includes(']]>openui:')) return 'message-marker'
  try {
    const parsed = createParser(schema, livePageLibrary.root).parse(source)
    if (parsed.mutationStatements.length) return 'mutation-disabled'
    if (parsed.queryStatements.length > 8 || parsed.queryStatements.some(({ toolAST, refreshAST }) =>
      refreshAST || toolAST?.k !== 'Str' || !QUERY_NAMES.some(name => name === toolAST.v),
    )) return 'unsupported-query'
    if (Object.keys(parsed.stateDeclarations).length) return 'state-declarations-disabled'
    if (parsed.meta.orphaned.length) return `unused-statement: ${parsed.meta.orphaned[0]}`
    if (parsed.meta.errors.length) return parsed.meta.errors[0].message
    if (parsed.meta.incomplete || parsed.meta.unresolved.length || parsed.root?.typeName !== 'Page' || parsed.root.partial) {
      return 'invalid-page'
    }
    return null
  } catch {
    return 'invalid-page'
  }
}

export function encodeLivePage(source: string) {
  return buildMessage({ content: source, attributes: { version: '1' }, end: true })
}

export function decodeLivePage(raw: string) {
  const message = parseMessage(raw)
  if (message.attributes.version !== '1' || !message.end) throw new Error('Unsupported live page file')
  return message.content
}
