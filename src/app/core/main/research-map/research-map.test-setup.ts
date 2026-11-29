// ALMNC-96.3 UI 測試共用資料：兩個有 MOC 的領域與對應的筆記索引列。
import { parseMoc } from '@/lib/moc/parse'
import type { IndexedNote } from '@/lib/vault-index/index-note'

export const M1 = 'M-20261127-100000-AAAA'
export const M2 = 'M-20261127-100000-BBBB'
export const N1 = 'N-20261127-100000-ABCD'
export const C1 = 'C-20261127-100000-AAAA'
export const C2 = 'C-20261127-100000-BBBB'
export const NOTE_PATH = '30 筆記/舊名稱.md'

const moc = (id: string, chapterId: string, name: string) => parseMoc(
  `---\nid: ${id}\nkind: domain\ntitle: ${name}\n---\n# ${name}\n## ③ 章節\n### ${name}的章節\n<!-- ${chapterId} -->\n- [[${N1}]] ── 相關\n`,
  `20 領域/${name}.md`,
)

export const MOCS = [moc(M1, C1, '資料工程'), moc(M2, C2, '工業工程')]

export const indexed = (path: string, frontmatter: Record<string, unknown> | null): IndexedNote =>
  ({ path, mtime: 0, frontmatter, tasks: [], links: [], aliases: [], tags: [], headings: [], blockIds: [] })

export const vaultNotes = () => new Map<string, IndexedNote>([
  ...MOCS.map(item => [item.path!, indexed(item.path!, { id: item.id, kind: 'domain', title: item.name })] as const),
  [NOTE_PATH, indexed(NOTE_PATH, { id: N1, type: 'knowledge', title: '舊名稱' })],
])

export const noteRaw = (id: string, title: string) => `---\nid: ${id}\ntitle: ${title}\ntype: knowledge\n---\n內文\n`
