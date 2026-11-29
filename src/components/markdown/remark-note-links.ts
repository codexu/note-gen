import { isResponseNotePath } from '@/lib/chat-ui/response-catalog'
import { linkMarkdownPaths } from './remark-artifacts'

const NOTE_LINK_PREFIX = '#notegen-note-'
export const UNAVAILABLE_NOTE_LINK = `${NOTE_LINK_PREFIX}unavailable`

export function createWorkspaceNoteLinks(paths: string[]) {
  const notes = [...new Set(paths.filter(isResponseNotePath))].sort()
  const exact = new Map<string, string>()
  const aliases = new Map<string, string | null>()
  notes.forEach((path, index) => {
    const token = `${NOTE_LINK_PREFIX}${index}`
    exact.set(path, token)
    const name = path.split('/').at(-1)!
    aliases.set(name, aliases.has(name) ? null : token)
    aliases.set(`./${path}`, token)
    if (path.includes('/')) aliases.set(path, token)
  })
  return { notes, exact, aliases }
}

export type WorkspaceNoteLinks = ReturnType<typeof createWorkspaceNoteLinks>

export function remarkNoteLinks({ links }: { links?: WorkspaceNoteLinks }) {
  if (!links) return
  const nativeToken = (path: string) => links.aliases.get(path.replaceAll('\\', '/'))
  return linkMarkdownPaths(
    [...links.aliases.keys()].filter(path => links.aliases.get(path)),
    nativeToken,
    href => {
      const explicit = href.startsWith('article:')
      try {
        const path = decodeURIComponent(explicit ? href.slice('article:'.length) : href).replaceAll('\\', '/')
        if (!isResponseNotePath(path)) return undefined
        return (explicit ? links.exact.get(path.replace(/^\.\//, '')) : nativeToken(path)) ?? UNAVAILABLE_NOTE_LINK
      } catch { return undefined }
    },
    path => {
      const name = path.split(/[\\/]/).at(-1) ?? path
      return links.aliases.get(name) ? name : path
    },
  )
}

export function noteLinkIndex(href: string | undefined): number | null {
  if (!href?.startsWith(NOTE_LINK_PREFIX)) return null
  const value = href.slice(NOTE_LINK_PREFIX.length)
  return /^(?:0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
}
