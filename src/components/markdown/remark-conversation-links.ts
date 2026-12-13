import { linkMarkdownPaths } from './remark-artifacts'

const prefix = '#notegen-conversation-'

export function remarkConversationLinks({ titles }: { titles?: string[] }) {
  if (!titles?.length) return
  const tokens = new Map(titles.map((title, index) => [title, prefix + index]))
  // Chinese titles can touch the surrounding sentence without spaces.
  return linkMarkdownPaths(
    titles.filter(Boolean),
    title => tokens.get(title),
    () => undefined,
    undefined,
    char => !char || !/[\p{Script=Latin}\p{N}_]/u.test(char),
  )
}

export function conversationLinkIndex(href?: string) {
  if (!href?.startsWith(prefix)) return null
  const value = href.slice(prefix.length)
  return /^(?:0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
}
