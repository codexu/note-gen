export interface ScheduleRecord {
  startedAt: number
  manual: boolean
  preview: boolean
  status: 'running' | 'completed' | 'empty' | 'failed' | 'stopped'
  notePath?: string
  tokenCount?: number
  goalReached?: boolean
  taskFingerprint?: string
  reportFingerprint?: string
}

// Never treat user text, command arguments or a malformed sync record as an
// execution marker. This also keeps ordinary messages off the JSON parse path.
export function readScheduleRecord(history?: string): ScheduleRecord | undefined {
  if (!history?.includes('"scheduledRun":')) return
  try {
    const raw: unknown = JSON.parse(history)?.scheduledRun
    if (!raw || typeof raw !== 'object') return
    const record = raw as Partial<ScheduleRecord>
    if (typeof record.startedAt !== 'number' || !Number.isSafeInteger(record.startedAt)
      || record.startedAt < 1 || record.startedAt > 8.64e15
      || typeof record.manual !== 'boolean' || typeof record.preview !== 'boolean'
      || !record.status || !['running', 'completed', 'empty', 'failed', 'stopped'].includes(record.status)) return
    return {
      startedAt: record.startedAt, status: record.status, manual: record.manual, preview: record.preview,
      notePath: typeof record.notePath === 'string' ? record.notePath : undefined,
      tokenCount: typeof record.tokenCount === 'number' && record.tokenCount > 0 ? record.tokenCount : undefined,
      goalReached: record.goalReached === true,
      taskFingerprint: typeof record.taskFingerprint === 'string' ? record.taskFingerprint : undefined,
      reportFingerprint: typeof record.reportFingerprint === 'string' ? record.reportFingerprint : undefined,
    }
  } catch {
    return
  }
}
