import type { JSONContent } from '@tiptap/core'
import Link from '@tiptap/extension-link'

// Tiptap's Markdown manager only reads and writes marks of text. The link of
// `[![alt](src)](href)` has to be put on the image here, and written with it.
export const MarkdownLink = Link.extend({
  parseMarkdown: (token, helpers) => {
    const attrs = { href: token.href, title: token.title || null }
    const content = helpers.parseInline(token.tokens || []).map(node => node.type === 'image'
      ? { ...node, marks: [...(node.marks || []), { type: 'link', attrs }] }
      : node)
    return helpers.applyMark('link', content, attrs)
  },
})

export function renderLinkedImage(image: string, node: JSONContent): string {
  const { href, title } = node.marks?.find(mark => mark.type === 'link')?.attrs || {}
  if (!href) return image
  return title
    ? `[${image}](${href} "${String(title).replace(/["\\]/g, '\\$&')}")`
    : `[${image}](${href})`
}
