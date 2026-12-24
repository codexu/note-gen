export type RecordViewMode = 'list' | 'compact' | 'cards'
export type RecordSortMode = 'newest' | 'oldest' | 'type'

export const DEFAULT_RECORD_VIEW_MODE: RecordViewMode = 'list'
export const DEFAULT_RECORD_SORT_MODE: RecordSortMode = 'newest'

export function normalizeRecordViewMode(value: unknown): RecordViewMode {
  return value === 'compact' || value === 'cards' ? value : DEFAULT_RECORD_VIEW_MODE
}

export function normalizeRecordSortMode(value: unknown): RecordSortMode {
  return value === 'oldest' || value === 'type' ? value : DEFAULT_RECORD_SORT_MODE
}

/** Older toolbar configurations stored position only in the array. */
export function normalizeRecordToolbarOrder(value: unknown) {
  if (!Array.isArray(value)) throw new Error('Invalid record toolbar settings')
  return value.map((entry: unknown, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid record toolbar item')
    const item = entry as Record<string, unknown>
    const order = item.order == null ? index
      : typeof item.order === 'string' && /^\d+$/.test(item.order) && Number.isSafeInteger(Number(item.order))
        ? Number(item.order) : item.order
    if (typeof item.id !== 'string' || typeof order !== 'number' || !Number.isFinite(order)) {
      throw new Error('Invalid record toolbar settings')
    }
    return { ...item, id: item.id, order }
  })
}
