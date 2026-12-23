import { getDb } from './index'
import { attachMarkTagIds, MARK_PREVIEW_CONTENT_SQL, type Mark } from './marks'
import type { RecordFilters } from '@/stores/mark'

export const RECORD_PAGE_SIZE = 48
type Cursor = Pick<Mark, 'id' | 'createdAt'>
type Direction = 'newer' | 'older' | 'from'

// One predicate for pages, searches, jumps, counts and explicit bulk actions.
// Keep the time boundary fixed for the lifetime of a query.
export function recordQuery(filters: RecordFilters, trash: boolean, now = new Date()) {
  const args: (string | number)[] = []
  const bind = (value: string | number) => {
    args.push(value)
    return '$' + args.length
  }
  const where = ['deleted = ' + bind(trash ? 1 : 0)]
  if (!trash && filters.tagId !== 'all' && filters.tagId > 0) {
    const tag = bind(filters.tagId)
    const family = `select ${tag} union select child.id from tags child join tags parent on parent.id = ${tag}
      where substr(child.name, 1, length(parent.name) + 1) = parent.name || '/'`
    where.push(`(tagId in (${family}) or exists (
      select 1 from record_tag_metadata meta, json_each(case when json_valid(meta.tagIds) then meta.tagIds else '[]' end) member
      where meta.markId = marks.id and member.value in (${family})
    ))`)
  }
  if (filters.selectedTypes.length) where.push('type in (' + filters.selectedTypes.map(bind).join(',') + ')')
  if (filters.timePreset === 'today') {
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    where.push('createdAt >= ' + bind(+start))
    start.setDate(start.getDate() + 1)
    where.push('createdAt < ' + bind(+start))
  } else if (filters.timePreset !== 'all') {
    const days = filters.timePreset === 'last7Days' ? 7 : 30
    where.push(`createdAt between ${bind(+now - days * 86400000)} and ${bind(+now)}`)
  }
  const search = filters.search.trim().toLowerCase()
  if (search) {
    const term = bind(search)
    where.push(`instr(lower(trim(coalesce(${MARK_PREVIEW_CONTENT_SQL}, '')) || ' ' ||
      trim(coalesce(substr(desc, 1, 500), '')) || ' ' || trim(coalesce(url, ''))), ${term}) > 0`)
  }
  const base = ' from marks where ' + where.join(' and ')
  const order = ' order by coalesce(createdAt, 0) desc, id desc'
  async function page(cursor?: Cursor, direction: Direction = 'older') {
    const db = await getDb()
    const values = [...args]
    let bound = ''
    if (cursor) {
      const comparator = direction === 'newer' ? '>' : direction === 'from' ? '<=' : '<'
      bound = ` and (coalesce(createdAt, 0), id) ${comparator} ($${values.push(cursor.createdAt)}, $${values.push(cursor.id)})`
    }
    const rows = await db.select<Mark[]>(`select id, tagId, type, sourceId, url, deleted, coalesce(createdAt, 0) as createdAt,
      coalesce(${MARK_PREVIEW_CONTENT_SQL}, '') as content, substr(desc, 1, 500) as desc`
      + base + bound + (direction === 'newer' ? ' order by coalesce(createdAt, 0), id' : order)
      + ' limit ' + (RECORD_PAGE_SIZE + 1), values)
    const more = rows.length > RECORD_PAGE_SIZE
    if (more) rows.pop()
    if (direction === 'newer') rows.reverse()
    return { rows: await attachMarkTagIds(rows), more }
  }

  return {
    page,
    async locate(id: number) {
      const db = await getDb()
      const rows = await db.select<Cursor[]>('select id, coalesce(createdAt, 0) as createdAt' + base + ' and id = $' + (args.length + 1), [...args, id])
      return rows[0]
    },
    async count() {
      const db = await getDb()
      const rows = await db.select<{ total: number }[]>('select count(*) as total' + base, args)
      return rows[0].total
    },
    async identities(selected?: ReadonlySet<number>) {
      const db = await getDb()
      const values = [...args]
      const restriction = selected
        ? ' and id in (select value from json_each($' + values.push(JSON.stringify([...selected])) + '))'
        : ''
      return db.select<Pick<Mark, 'id' | 'sourceId'>[]>('select id, sourceId' + base + restriction + order, values)
    },
    async images() {
      const db = await getDb()
      return db.select<Pick<Mark, 'id' | 'type' | 'url'>[]>('select id, type, url' + base
        + " and type in ('image','scan')" + order, args)
    },
  }
}
