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
