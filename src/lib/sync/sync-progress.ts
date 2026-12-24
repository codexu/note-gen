import type { SwitchOperationProgress } from './platform-switch-plan'

type Work = Pick<SwitchOperationProgress, 'current' | 'total' | 'processedBytes' | 'totalBytes'>

// Ephemeral, scoped to a single operation. Never use estimates as receipts.
export interface SyncEstimate {
  percent: number
  segment: string
  sampledAt: number
  sampledPercent: number
  rate?: number
}

function fraction(work: Work) {
  if (!(work.total > 0)) return 0
  const items = Math.min(1, Math.max(0, work.current / work.total))
  if (!work.totalBytes || work.totalBytes <= 0 || work.processedBytes === undefined) return items
  // Small files still cost a request even when a large attachment dominates.
  const bytes = Math.min(1, Math.max(0, work.processedBytes / work.totalBytes))
  return items * 0.4 + bytes * 0.6
}

export function estimateProgress(
  previous: SyncEstimate | null, work: Work, segment = 'transfer', from = 0, to = 100,
): SyncEstimate {
  const now = Date.now()
  const percent = Math.min(99, Math.max(previous?.percent ?? 0, from + (to - from) * fraction(work)))
  const elapsed = previous ? now - previous.sampledAt : 0
  // Never include user decisions, offline pauses or jumps between phases
  // in throughput. With no reliable total we can only show the stage floor.
  if (!previous || previous.segment !== segment || elapsed < 0 || elapsed > 30_000 || !work.total) {
    return { percent, segment, sampledAt: now, sampledPercent: percent }
  }
  if (elapsed < 1500 || percent <= previous.sampledPercent) return { ...previous, percent }
  const rate = (percent - previous.sampledPercent) * 1000 / elapsed
  return {
    percent, segment, sampledPercent: percent, sampledAt: now,
    rate: previous.rate ? previous.rate * 0.65 + rate * 0.35 : rate,
  }
}

export function estimateSwitch(previous: SyncEstimate | null, event: SwitchOperationProgress) {
  const within = (from: number, to: number) =>
    estimateProgress(previous, event, event.phase + from, from, to)
  switch (event.phase) {
    case 'list': return within(4, 6)
    case 'scan':
      if (event.source === 'local') return within(0, 4)
      return event.module === 'notes' || event.module === 'assets' ? within(6, 13) : within(13, 15)
    case 'compare': return within(15, 20)
    case 'backup': return within(20, 26)
    case 'validate': return event.source === 'local' ? within(26, 27) : within(27, 30)
    case 'apply': return within(30, 90)
    case 'verify': return event.source === 'local' ? within(97, 99) : within(90, 97)
    case 'start':
      // Self-hosted activation may include the first transfer itself.
      switch (event.startupTask) {
        case 'workspace': case 'recover': case 'connect': return within(0, 5)
        case 'scanFiles': case 'scanData': return within(5, 20)
        case 'prepare': return within(20, 30)
        case 'push': return within(30, 55)
        case 'pull': return within(55, 75)
        case 'bootstrap': return within(30, 90)
        case 'apply': return within(75, 97)
        case 'refresh': return within(0, 99)
        case 'save': return within(99, 99)
        default: return within(0, 99)
      }
  }
}
