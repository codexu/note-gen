export function stableSyncValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSyncValue).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableSyncValue((value as Record<string, unknown>)[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** Compare the original JSON, including fields older clients don't understand.
 * Leave malformed rows for the caller's schema validator. */
export function uniqueSnapshotRows<T>(rows: T[], key: 'id' | 'syncId'): T[] {
  const seen = new Map<string | number, T>()
  return rows.filter(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return true
    const id = (row as Record<string, unknown>)[key]
    if (typeof id !== 'string' && typeof id !== 'number') return true
    if (!seen.has(id)) {
      seen.set(id, row)
      return true
    }
    if (stableSyncValue(seen.get(id)) !== stableSyncValue(row)) throw new Error('Conflicting sync identities')
    return false
  })
}
