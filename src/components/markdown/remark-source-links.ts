import { isResponseNotePath } from '@/lib/chat-ui/response-catalog'

export const SOURCE_LINK_PREFIX = '#notegen-source-'

interface MarkdownNode {
  type: string
  url?: string
  children?: MarkdownNode[]
}

function citationKey(href: string, encoded = true): string | null {
  // Record keys are opaque aliases from the cited-source list. The host resolves their identity.
  if (href.startsWith('record:')) return href
  if (!href.startsWith('article:')) return null
  try {
    const raw = href.slice('article:'.length)
    const path = encoded ? decodeURIComponent(raw) : raw
    return isResponseNotePath(path) ? `article:${path}` : null
  } catch { return null }
}

/** Convert only actual knowledge citations before the ordinary URL sanitizer runs. */
export function remarkSourceLinks({ sourceKeys }: { sourceKeys: string[] }) {
  const links = new Map(sourceKeys.flatMap((key, index) => {
    const normalized = citationKey(key, false)
    return normalized ? [[normalized, `${SOURCE_LINK_PREFIX}${index}`] as const] : []
  }))
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode, depth = 0): void => {
      if (depth > 64 || node.type === 'code' || node.type === 'html' || node.type === 'image') return
      if ((node.type === 'link' || node.type === 'definition') && node.url) {
        const key = citationKey(node.url)
        const token = key ? links.get(key) : undefined
        if (token) node.url = token
        return
      }
      if (!node.children) return
      for (let index = 0; index < node.children.length; index++) {
        const child = node.children[index]
        // Older replies sometimes invented chat URLs. Keep their label, but
        // leave navigation exclusively to the app's saved conversation button.
        if (child.type === 'link' && child.url && /^(?:(?:chat|conversation):|notegen:\/{0,2}(?:chats?|conversations?)\b)/i.test(child.url)) {
          const label = child.children ?? []
          node.children.splice(index, 1, ...label)
          index += label.length - 1
          continue
        }
        visit(child, depth + 1)
      }
    }
    visit(tree)
  }
}

export function sourceLinkIndex(href: string | undefined): number | null {
  if (!href?.startsWith(SOURCE_LINK_PREFIX)) return null
  const value = href.slice(SOURCE_LINK_PREFIX.length)
  return /^(?:0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
}
