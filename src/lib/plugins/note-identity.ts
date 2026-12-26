import { db, executeRecordTransaction } from '@/db'

// Identities belong to a local workspace. Do not write metadata into Markdown.
// The old id field is deliberately left alone for existing callers.
const table = 'plugin_note_identities'
let ready: Promise<unknown> | undefined
let pending: Promise<unknown> = Promise.resolve()

function serialize<T>(work: () => Promise<T>) {
  const next = pending.then(async () => {
    ready ??= db.execute(`create table if not exists plugin_note_identities (
      workspace text not null, path text not null, identity text not null unique,
      primary key (workspace, path))`).catch(error => { ready = undefined; throw error })
    await ready
    return work()
  })
  pending = next.catch(() => undefined)
  return next
}

function normalize(path: string) { return path.replace(/\\/g, '/').replace(/\/+$/, '') }

async function lookup(workspace: string, paths: string[]) {
  const rows = new Map<string, string>()
  for (let index = 0; index < paths.length; index += 300) {
    const batch = paths.slice(index, index + 300)
    const values = await db.select<Array<{ path: string; identity: string }>>(
      'select path, identity from ' + table + ' where workspace = ? and path in (' + batch.map(() => '?').join(',') + ')',
      [workspace, ...batch],
    )
    for (const entry of values) rows.set(entry.path, entry.identity)
  }
  return rows
}

export function identifyNotes(workspace: string, paths: string[]) {
  return serialize(async () => {
    const keys = paths.map(normalize)
    const rows = await lookup(workspace, keys)
    const missing = [...new Set(keys.filter(path => !rows.has(path)))]
    if (missing.length) {
      await executeRecordTransaction(missing.map(path => ({
        sql: 'insert or ignore into plugin_note_identities(workspace,path,identity) values(?,?,?)',
        values: [workspace, path, crypto.randomUUID()],
      })))
      for (const [path, id] of await lookup(workspace, missing)) rows.set(path, id)
    }
    return keys.map(path => {
      const id = rows.get(path)
      if (!id) throw new Error('Note identity changed during lookup')
      return id
    })
  })
}

// An identity outage must not turn an already committed write into a retry.
export async function optionalIdentity(workspace: string, path: string) {
  try {
    const [stableId] = await identifyNotes(workspace, [path])
    return { stableId }
  } catch {
    return {}
  }
}

// Editors and the file watcher can report the same rename. Only move rows
// still at the old path. Never merge two notes merely because they match.
export function moveIdentities(workspace: string, previous: string, next?: string) {
  const path = normalize(previous)
  const destination = next && normalize(next)
  if (!path || path === destination) return Promise.resolve(undefined)
  return serialize(async () => {
    const rows = await lookup(workspace, [path])
    const where = ' where workspace = ? and (path = ? or substr(path,1,length(?) + 1) = ? || char(47))'
    const values = [workspace, path, path, path]
    if (destination) {
      await db.execute('update plugin_note_identities set path = ? || substr(path,length(?) + 1)' + where, [destination, path, ...values])
    } else {
      await db.execute('delete from plugin_note_identities' + where, values)
    }
    return rows.get(path)
  })
}
