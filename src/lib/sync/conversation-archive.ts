export interface ConversationArchive {
  archivedAt?: number | null
  // 保留恢复操作的时间，避免另一端较新的普通消息重新带回旧归档。
  archiveUpdatedAt?: number | null
}

// 未操作过归档的会话保持原有序列化结果，兼容旧快照和哈希。
export function conversationArchiveFields(value: ConversationArchive | Record<string, unknown>): ConversationArchive {
  const archivedAt = value.archivedAt ?? null
  const archiveUpdatedAt = value.archiveUpdatedAt ?? archivedAt
  if (archiveUpdatedAt === null) return {}
  if (typeof archiveUpdatedAt !== 'number' || !Number.isSafeInteger(archiveUpdatedAt)
    || archiveUpdatedAt <= 0 || archiveUpdatedAt > 8_640_000_000_000_000
    || (archivedAt !== null && archivedAt !== archiveUpdatedAt)) {
    throw new Error('Invalid conversation archive timestamp')
  }
  return { archivedAt: archivedAt === null ? null : archiveUpdatedAt, archiveUpdatedAt }
}

// 读取同步快照期间用户仍然可以归档或恢复。普通合并只写入更新的操作，
// 而已确认的整份快照替换需要精确还原快照（包括旧版缺省值）。
export function conversationArchiveAssignment(column: 'archivedAt' | 'archiveUpdatedAt' | 'syncUpdatedAt', replace: boolean) {
  if (replace) return `${column} = excluded.${column}`
  if (column === 'syncUpdatedAt') {
    return `syncUpdatedAt = case when conversations.archiveUpdatedAt > coalesce(excluded.syncUpdatedAt, 0)
      then conversations.syncUpdatedAt else excluded.syncUpdatedAt end`
  }
  return `${column} = case
    when excluded.archiveUpdatedAt > coalesce(conversations.archiveUpdatedAt, 0)
      or (excluded.archiveUpdatedAt = conversations.archiveUpdatedAt and excluded.archivedAt is null)
    then excluded.${column} else conversations.${column} end`
}
