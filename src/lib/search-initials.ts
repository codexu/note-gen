import { pinyin } from 'pinyin-pro'

const cache = new Map<string, string>()

export function titleInitials(title: string) {
  if (!/\p{Script=Han}/u.test(title)) return ''
  const existing = cache.get(title)
  if (existing !== undefined) return existing
  const value = pinyin(title, { pattern: 'first', toneType: 'none', separator: '' })
    .toLowerCase().replace(/[^a-z0-9]/g, '')
  if (cache.size >= 10000) cache.clear()
  cache.set(title, value)
  return value
}

// Resolve only visible hits. Use the same pronunciation as the title matcher
// and original string offsets so punctuation and emoji do not shift the mark.
export function matchedInitials(title: string, query: string) {
  if (!query || !title) return
  const parts = pinyin(title, { type: 'all', toneType: 'none', nonZh: 'spaced' })
  let letters = ''
  let original = ''
  const offsets: number[] = []
  for (const part of parts) {
    const first = part.first.toLowerCase().replace(/[^a-z0-9]/g, '')
    for (let i = 0; i < first.length; i++) offsets.push(original.length)
    letters += first
    original += part.origin
  }
  const index = letters.indexOf(query.toLowerCase())
  if (index < 0 || original !== title) return
  const start = offsets[index]
  const last = offsets[index + query.length - 1]
  const end = last + (title.codePointAt(last)! > 0xffff ? 2 : 1)
  return title.slice(start, end)
}
