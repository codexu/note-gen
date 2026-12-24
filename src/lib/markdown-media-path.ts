import { invoke } from '@tauri-apps/api/core'
import { readDir, readTextFile } from '@tauri-apps/plugin-fs'

import emitter from '@/lib/emitter'
import {
  getCurrentEditorWorkspaceRoot,
  getEditorPathMutationRevision,
  markEditorPathMutation,
  prepareActiveEditorDeactivation,
  runEditorPathWriteTransaction,
} from '@/lib/editor-deactivation'
import { resolveImagePathFromMarkdown, toMarkdownImagePath } from '@/lib/markdown-image-path'
import { getFilePathOptions } from '@/lib/workspace'
import type { markdownLanguage } from '@codemirror/lang-markdown'
import useArticleStore, { type DirTree } from '@/stores/article'

export const linkPreference = 'fileManager.updateLocalLinks'

export interface WorkspacePathMove {
  sourcePath: string
  targetPath: string
}

export interface RewrittenMarkdownFile {
  path: string
  content: string
}

export type PendingMediaPathUpdate = RewrittenMarkdownFile & { previousContent: string }
type CommittedMediaPathUpdate = PendingMediaPathUpdate & { revision: number }

const MARKDOWN_FILE_RE = /\.(?:md|markdown)$/i
const EXTERNAL_MEDIA_PATH_RE = /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i
const HTML_IMAGE_RE = /<img\b([^>]*?\bsrc\s*=\s*)(["'])(.*?)\2([^>]*)>/gi
const MARKDOWN_IMAGE_TITLE_RE = /^(.*)([\t ]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))$/

function normalizeWorkspacePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
}

function normalizeMoves(moves: WorkspacePathMove[]): WorkspacePathMove[] {
  return moves
    .map(move => ({
      sourcePath: normalizeWorkspacePath(move.sourcePath),
      targetPath: normalizeWorkspacePath(move.targetPath),
    }))
    .filter(move => move.sourcePath && move.targetPath && move.sourcePath !== move.targetPath)
    .sort((a, b) => b.sourcePath.length - a.sourcePath.length)
}

function mapPathForward(path: string, moves: WorkspacePathMove[]): string {
  const normalizedPath = normalizeWorkspacePath(path)
  const move = moves.find(candidate => (
    normalizedPath === candidate.sourcePath || normalizedPath.startsWith(`${candidate.sourcePath}/`)
  ))

  if (!move) return normalizedPath
  return `${move.targetPath}${normalizedPath.slice(move.sourcePath.length)}`
}

function mapPathBackward(path: string, moves: WorkspacePathMove[]): string {
  const normalizedPath = normalizeWorkspacePath(path)
  const move = moves.find(candidate => (
      normalizedPath === candidate.targetPath || normalizedPath.startsWith(`${candidate.targetPath}/`)
    ))

  if (!move) return normalizedPath
  return `${move.sourcePath}${normalizedPath.slice(move.targetPath.length)}`
}

function splitPathSuffix(path: string): { pathname: string; suffix: string } {
  const suffixIndex = path.search(/[?#]/)
  if (suffixIndex < 0) return { pathname: path, suffix: '' }
  return { pathname: path.slice(0, suffixIndex), suffix: path.slice(suffixIndex) }
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

function preservePathEncoding(path: string, originalPath: string): string {
  return /%[\da-f]{2}/i.test(originalPath)
    ? path.split('/').map(segment => encodeURIComponent(segment)).join('/')
    : path
}

function isEscaped(content: string, index: number): boolean {
  let slashCount = 0
  for (let cursor = index - 1; cursor >= 0 && content[cursor] === '\\'; cursor--) {
    slashCount++
  }
  return slashCount % 2 === 1
}

function findClosingBracket(content: string, startIndex: number): number {
  let depth = 1
  for (let cursor = startIndex; cursor < content.length; cursor++) {
    if (isEscaped(content, cursor)) continue
    if (content[cursor] === '[') depth++
    if (content[cursor] === ']') depth--
    if (depth === 0) return cursor
  }
  return -1
}

function findClosingParenthesis(content: string, startIndex: number): number {
  let depth = 1
  let angleDestination = false
  let quote: '"' | "'" | null = null

  for (let cursor = startIndex; cursor < content.length; cursor++) {
    const character = content[cursor]
    if (isEscaped(content, cursor)) continue

    if (angleDestination) {
      if (character === '>') angleDestination = false
      continue
    }

    if (quote) {
      if (character === quote) quote = null
      continue
    }

    if (character === '<' && content.slice(startIndex, cursor).trim() === '') {
      angleDestination = true
      continue
    }
    if (
      (character === '"' || character === "'")
      && cursor > startIndex
      && /[\t ]/.test(content[cursor - 1])
    ) {
      quote = character
      continue
    }
    if (character === '(') depth++
    if (character === ')') depth--
    if (depth === 0) return cursor
  }

  return -1
}

function rewriteMarkdownImages(content: string, rewriteSource: (source: string) => string): string {
  let cursor = 0
  let rewritten = ''

  while (cursor < content.length) {
    const imageStart = content.indexOf('![', cursor)
    if (imageStart < 0) {
      rewritten += content.slice(cursor)
      break
    }

    if (isEscaped(content, imageStart)) {
      rewritten += content.slice(cursor, imageStart + 2)
      cursor = imageStart + 2
      continue
    }

    const altEnd = findClosingBracket(content, imageStart + 2)
    if (altEnd < 0 || content[altEnd + 1] !== '(') {
      rewritten += content.slice(cursor, imageStart + 2)
      cursor = imageStart + 2
      continue
    }

    const imageEnd = findClosingParenthesis(content, altEnd + 2)
    if (imageEnd < 0) {
      rewritten += content.slice(cursor)
      break
    }

    const destination = content.slice(altEnd + 2, imageEnd)
    const leadingWhitespace = destination.match(/^[\t ]*/)?.[0] ?? ''
    const trailingWhitespace = destination.match(/[\t ]*$/)?.[0] ?? ''
    const destinationBody = destination.slice(
      leadingWhitespace.length,
      destination.length - trailingWhitespace.length,
    )

    let source = destinationBody
    let title = ''
    if (destinationBody.startsWith('<')) {
      const angleEnd = destinationBody.indexOf('>')
      if (angleEnd >= 0) {
        source = destinationBody.slice(0, angleEnd + 1)
        title = destinationBody.slice(angleEnd + 1)
      }
    } else {
      const titleMatch = destinationBody.match(MARKDOWN_IMAGE_TITLE_RE)
      if (titleMatch) {
        source = titleMatch[1]
        title = titleMatch[2]
      }
    }

    rewritten += content.slice(cursor, altEnd + 2)
    rewritten += `${leadingWhitespace}${rewriteSource(source)}${title}${trailingWhitespace})`
    cursor = imageEnd + 1
  }

  return rewritten
}

export function collectLocalMarkdownImagePaths(
  content: string,
  markdownPath: string,
): string[] {
  const paths = new Set<string>()
  const normalizedMarkdownPath = normalizeWorkspacePath(markdownPath)
  const collectSource = (source: string) => {
    const wrappedInAngles = source.startsWith('<') && source.endsWith('>')
    const unwrappedSource = wrappedInAngles ? source.slice(1, -1) : source
    const { pathname } = splitPathSuffix(unwrappedSource)
    const decodedPathname = decodePath(pathname)

    if (
      !decodedPathname
      || EXTERNAL_MEDIA_PATH_RE.test(decodedPathname)
      || decodedPathname.startsWith('/')
      || decodedPathname.startsWith('\\')
    ) {
      return source
    }

    const resolvedPath = normalizeWorkspacePath(
      resolveImagePathFromMarkdown(normalizedMarkdownPath, decodedPathname),
    )
    if (
      resolvedPath
      && !resolvedPath.split('/').some(segment => segment.startsWith('.'))
    ) {
      paths.add(resolvedPath)
    }

    return source
  }

  rewriteMarkdownImages(content, collectSource)
  // Only image syntax is inspected. Ordinary Markdown links remain regular attachments.
  content.replace(
    HTML_IMAGE_RE,
    (_match, _before: string, _quote: string, source: string) => {
      collectSource(source)
      return _match
    },
  )

  return [...paths]
}

function rewriteMediaSource(
  source: string,
  previousMarkdownPath: string,
  currentMarkdownPath: string,
  moves: WorkspacePathMove[],
): string {
  const wrappedInAngles = source.startsWith('<') && source.endsWith('>')
  const unwrappedSource = wrappedInAngles ? source.slice(1, -1) : source
  const { pathname, suffix } = splitPathSuffix(unwrappedSource)
  const decodedPathname = decodePath(pathname)

  if (
    !decodedPathname
    || EXTERNAL_MEDIA_PATH_RE.test(decodedPathname)
    || decodedPathname.startsWith('/')
  ) {
    return source
  }

  const previousMediaPath = resolveImagePathFromMarkdown(previousMarkdownPath, decodedPathname)
  const currentMediaPath = mapPathForward(previousMediaPath, moves)
  const markdownMoved = previousMarkdownPath !== currentMarkdownPath
  const mediaMoved = previousMediaPath !== currentMediaPath

  if (!markdownMoved && !mediaMoved) return source

  const rewrittenPath = preservePathEncoding(
    toMarkdownImagePath(currentMarkdownPath, currentMediaPath),
    pathname,
  )
  const rewrittenSource = `${rewrittenPath}${suffix}`
  const safeSource = rewrittenSource.replace(/</g, '%3C').replace(/>/g, '%3E')
  return wrappedInAngles || /[\s()]/.test(safeSource) ? `<${safeSource}>` : safeSource
}

export function rewriteMarkdownMediaPaths(
  content: string,
  previousMarkdownPath: string,
  currentMarkdownPath: string,
  pathMoves: WorkspacePathMove[],
): string {
  const moves = normalizeMoves(pathMoves)
  if (moves.length === 0) return content

  const rewriteSource = (source: string) => rewriteMediaSource(
    source,
    normalizeWorkspacePath(previousMarkdownPath),
    normalizeWorkspacePath(currentMarkdownPath),
    moves,
  )

  return rewriteMarkdownImages(content, rewriteSource)
    .replace(HTML_IMAGE_RE, (_match, before: string, quote: string, source: string, after: string) => (
      `<img${before}${quote}${rewriteSource(source)}${quote}${after}>`
    ))
}

// Rewrite only destination spans. Serializing an AST would also change unrelated
// whitespace, code samples, escaped labels and line endings.
function rewriteLocalLinks(
  parser: typeof markdownLanguage.parser,
  content: string, previous: string, current: string,
  resolve: (before: string) => string | undefined, includeLinks: boolean, skip: () => void,
  changed?: (before: string, after: string) => void,
) {
  if (!content.includes('[') && !content.includes('<')) return content
  const edits: Array<{ from: number; to: number; value: string }> = []
  function rewrite(source: string) {
    const angles = source.startsWith('<') && source.endsWith('>')
    const { pathname, suffix } = splitPathSuffix(angles ? source.slice(1, -1) : source)
    if (!pathname || EXTERNAL_MEDIA_PATH_RE.test(pathname) || pathname.startsWith('/')) return source
    let decoded: string
    try { decoded = decodeURIComponent(pathname) } catch { skip(); return source }
    if (decoded.includes('\\') || decoded.startsWith('/') || EXTERNAL_MEDIA_PATH_RE.test(decoded)) {
      skip()
      return source
    }
    const segments = previous.split('/').slice(0, -1)
    for (const part of decoded.split('/')) {
      if (part === '..') {
        if (!segments.length) { skip(); return source }
        segments.pop()
      } else if (part && part !== '.') segments.push(part)
    }
    const before = segments.join('/')
    const after = resolve(before)
    if (after === undefined) { skip(); return source }
    if (previous === current && before === after) return source
    const relative = toMarkdownImagePath(current, after)
    if (relative === toMarkdownImagePath(previous, before)) return source
    changed?.(before, after)
    const prefix = pathname.startsWith('./') && !relative.startsWith('.') ? './' : ''
    const value = prefix + relative.split('/').map(part =>
      (/%[\da-f]{2}/i.test(pathname) ? encodeURIComponent(part) : part.replace(/[%#?<>]/g, encodeURIComponent))
        .replace(/\(/g, '%28').replace(/\)/g, '%29')
    ).join('/') + suffix
    return angles || /\s/.test(value) ? '<' + value + '>' : value
  }
  parser.parse(content).iterate({
    enter(node) {
      if (node.name === 'URL') {
        const parent = node.node.parent?.name
        if (parent !== 'Image' && !(includeLinks && (parent === 'Link' || parent === 'LinkReference'))) return
        const source = content.slice(node.from, node.to)
        const value = rewrite(source)
        if (value !== source) edits.push({ from: node.from, to: node.to, value })
      } else if (node.name === 'HTMLTag' || node.name === 'HTMLBlock') {
        const raw = content.slice(node.from, node.to)
        if (/<(?:pre|code|script|style)(?:\s|>)/i.test(raw)) return false
        const value = raw.replace(HTML_IMAGE_RE, (match: string, before: string, quote: string, src: string, after: string) => {
          const next = rewrite(src).replace(/^<(.+)>$/, '$1')
          return match.slice(0, 4) + before + quote + next + quote + after + '>'
        })
        if (value !== raw) edits.push({ from: node.from, to: node.to, value })
        return false
      }
    },
  })
  for (const { from, to, value } of edits.reverse()) content = content.slice(0, from) + value + content.slice(to)
  return content
}

// Reuse the same parser for background repair. Only the destination
// of a confirmed move can change, never prose or fenced code.
export async function rewriteReceivedLinks(
  text: string, previous: string, current: string, resolve: (before: string) => string | undefined,
) {
  const { markdownLanguage } = await import('@codemirror/lang-markdown')
  const links = new Map<string, string>()
  const content = rewriteLocalLinks(markdownLanguage.parser, text, previous, current, resolve,
    localStorage.getItem(linkPreference) !== 'off', () => {}, (before, after) => links.set(before, after))
  return { content, links }
}

type FileLocation = Awaited<ReturnType<typeof getFilePathOptions>>

async function listWorkspaceMarkdownFiles(
  root: FileLocation, known: Set<string>, assertCurrent?: () => void,
) {
  const markdownFiles: string[] = []
  const pending = ['']
  for (let i = 0; i < pending.length;) {
    assertCurrent?.()
    const batch = pending.slice(i, i + 6)
    i += batch.length
    await Promise.all(batch.map(async directory => {
      const entries = await readDir(root.path + directory, { baseDir: root.baseDir })
      for (const entry of entries) {
        if (entry.isSymlink || entry.name.startsWith('.')) continue
        const path = directory ? directory + '/' + entry.name : entry.name
        known.add(path)
        if (entry.isDirectory) pending.push(path)
        else if (entry.isFile && MARKDOWN_FILE_RE.test(entry.name)) markdownFiles.push(path)
      }
    }))
  }
  return markdownFiles
}

export interface LinkRewriteOptions {
  includeLinks?: boolean
  restore?: PendingMediaPathUpdate[]
  assertCurrent?: () => void
  skipped?: number
  checkUpdate?: (path: string) => void
}

export async function rewriteWorkspaceMarkdownMediaPaths(
  pathMoves: WorkspacePathMove[], options: LinkRewriteOptions = {},
): Promise<PendingMediaPathUpdate[]> {
  const moves = normalizeMoves(pathMoves)
  if (moves.length === 0) return []
  const workspaceRoot = await getCurrentEditorWorkspaceRoot()
  const root = await getFilePathOptions('')
  root.path = root.path.replace(/[\\/]+$/, '') + '/'
  options.assertCurrent?.()
  const readMarkdownFile = (path: string) => readTextFile(root.path + path, { baseDir: root.baseDir })
  const writeMarkdownFile = async (path: string, content: string, expected: string) => {
    options.assertCurrent?.()
    const { writeSelfHostedWorkspaceTextGuarded } = await import('@/lib/self-hosted-sync/files')
    options.assertCurrent?.()
    const result = await writeSelfHostedWorkspaceTextGuarded(path, content, expected)
    if (result === 'conflict') throw new Error(path)
    if (result === 'written') return
    options.assertCurrent?.()
    await invoke('replace_local_note_links', { workspaceRoot, relativePath: path, expected, content })
  }
  const currentActivePath = normalizeWorkspacePath(useArticleStore.getState().activeFilePath)
  const updates: PendingMediaPathUpdate[] = []
  if (options.restore) {
    for (const update of options.restore) {
      updates.push({
        path: mapPathForward(update.path, moves),
        previousContent: update.content,
        content: update.previousContent,
      })
    }
  } else {
    const known = new Set<string>()
    const files = await listWorkspaceMarkdownFiles(root, known, options.assertCurrent)
    const { markdownLanguage } = await import('@codemirror/lang-markdown')
    const byTarget = [...moves].sort((a, b) => b.targetPath.length - a.targetPath.length)
    // A remote-only attachment can belong to the moved directory even
    // if this device has never downloaded it. Use only known file entries.
    const addRemote = (nodes: DirTree[], prefix: string) => {
      for (const node of nodes) {
        if (node.isSymlink || node.name.startsWith('.') || node.isEditing) continue
        const path = prefix + node.name
        if (node.isFile && !node.isLocale && node.sha) known.add(mapPathForward(path, moves))
        if (node.children) addRemote(node.children, path + '/')
      }
    }
    addRemote(useArticleStore.getState().fileTree, '')
    for (let i = 0; i < files.length; i += 8) {
      options.assertCurrent?.()
      const batch = await Promise.all(files.slice(i, i + 8).map(async path => {
        const previousContent = await readMarkdownFile(path)
        const previous = mapPathBackward(path, byTarget)
        const content = rewriteLocalLinks(markdownLanguage.parser, previousContent, previous, path, before => {
          const after = mapPathForward(before, moves)
          if (previous === path && before === after) return before
          return known.has(after) && mapPathBackward(after, byTarget) === before ? after : undefined
        }, options.includeLinks !== false, () => { options.skipped = (options.skipped ?? 0) + 1 })
        return { path, previousContent, content }
      }))
      updates.push(...batch.filter(update => update.content !== update.previousContent))
    }
  }

  // Commit the active document last so its canonical editor update can follow
  // the serialized disk write without awaiting unrelated files in between.
  updates.sort((left, right) => (
    Number(left.path === currentActivePath) - Number(right.path === currentActivePath)
  ))

  const committedUpdates: CommittedMediaPathUpdate[] = []
  try {
    for (const update of updates) {
      options.assertCurrent?.()
      options.checkUpdate?.(update.path)
      markEditorPathMutation(update.path)
      const committedUpdateRef: { current: CommittedMediaPathUpdate | null } = { current: null }
      const didCommit = await runEditorPathWriteTransaction(update.path, async ({ hasQueuedSave }) => {
        const latestContent = await readMarkdownFile(update.path)
        options.assertCurrent?.()
        if (latestContent !== update.previousContent || hasQueuedSave()) return false
        const nextContent = update.content
        await writeMarkdownFile(update.path, nextContent, latestContent)
        const targetIsActive = useArticleStore.getState().activeFilePath === update.path
        const editorIsStable = !targetIsActive || prepareActiveEditorDeactivation()
        if (!editorIsStable || hasQueuedSave()) {
          try { await writeMarkdownFile(update.path, latestContent, nextContent) }
          catch { throw new LinkRollbackError() }
          return false
        }
        markEditorPathMutation(update.path)
        committedUpdateRef.current = {
          path: update.path,
          content: nextContent,
          previousContent: latestContent,
          revision: getEditorPathMutationRevision(update.path),
        }
        return true
      })
      if (!didCommit) {
        throw new Error(`Markdown changed while rewriting media paths: ${update.path}`)
      }
      const committedUpdate = committedUpdateRef.current
      if (committedUpdate) {
        committedUpdates.push(committedUpdate)
      }
    }
  } catch (error) {
    const restored = await Promise.allSettled(committedUpdates.map(async update => {
      options.assertCurrent?.()
      markEditorPathMutation(update.path)
      return runEditorPathWriteTransaction(update.path, async () => {
        const currentContent = await readMarkdownFile(update.path)
        if (currentContent !== update.content) return false
        await writeMarkdownFile(update.path, update.previousContent, update.content)
        markEditorPathMutation(update.path)
        return true
      })
    }))
    if (restored.some(result => result.status === 'rejected' || !result.value)) throw new LinkRollbackError()
    throw error
  }

  for (const update of committedUpdates) {
    if (getEditorPathMutationRevision(update.path) !== update.revision) continue
    emitter.emit('editor-file-content-updated', { path: update.path, content: update.content })
    const latestArticleStore = useArticleStore.getState()
    if (latestArticleStore.activeFilePath === update.path) {
      latestArticleStore.setCurrentArticle(update.content)
      emitter.emit('external-content-update', update.content)
    }
  }

  return committedUpdates
}

export class LinkRollbackError extends Error {}
