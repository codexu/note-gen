import { v4 as uuid } from 'uuid'
import { create } from 'zustand'
import {
  claimChatSchedule, finishChatSchedule, initChatSchedules, loadChatSchedules,
  moveChatSchedule, releaseChatSchedule, removeChatSchedule, saveChatSchedule,
} from '@/db/chat-schedules'
import {
  followingOccurrence, nextOccurrence, normalizeSchedule, scheduleExpired,
  type ChatSchedule, type ScheduleDraft, type ScheduleOutcome,
} from '@/lib/chat-schedule/plan'

interface ChatScheduleState {
  plans: ReadonlyMap<string, ChatSchedule>
  workspace: string
  init: (workspace: string, instanceId?: string) => Promise<void>
  refresh: () => Promise<void>
  retryPending: () => Promise<void>
  save: (syncId: string, draft: ScheduleDraft) => Promise<void>
  action: (syncId: string, action: 'pause' | 'resume' | 'skip' | 'remove') => Promise<void>
  claim: (syncId: string, manual: boolean, preview?: boolean) => Promise<ChatSchedule | null>
  release: (plan: ChatSchedule, previous: ChatSchedule) => Promise<void>
  finish: (plan: ChatSchedule, outcome: ScheduleOutcome) => Promise<void>
}

let instance = ''
let ready: Promise<void> | undefined
let refreshSequence = 0
let claimSequence = 0
const gracePeriod = 5 * 60_000
const claims = new Map<string, { revision: number; previousRevision: number; automatic: boolean }>()
const pending = new Map<string, { plan: ChatSchedule; flush: () => Promise<void> }>()
let refreshPending = false

async function retryDatabase<T>(operation: () => Promise<T>): Promise<T> {
  for (const delay of [100, 400]) {
    try {
      return await operation()
    } catch {
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
  return operation()
}

// 只重试带 runId 条件的终态写入，不重新领取或调用模型。同一次运行的并发重试共用一个请求。
function settleRun(plan: ChatSchedule, write: () => Promise<void>, get: () => ChatScheduleState) {
  const runId = plan.runId
  if (!runId) return Promise.resolve()
  const existing = pending.get(runId)
  if (existing) return existing.flush()
  let inFlight: Promise<void> | undefined
  const flush = () => {
    inFlight ??= retryDatabase(write).then(async () => {
      pending.delete(runId)
      claims.delete(runId)
      if (get().workspace === plan.workspace) {
        // 写入已提交。读失败只重试刷新，不能把本次执行误报为失败。
        await get().refresh().catch(error => console.warn('Unable to refresh completed schedule', error))
      }
    }).finally(() => { inFlight = undefined })
    return inFlight
  }
  pending.set(runId, { plan, flush })
  return flush()
}

const useChatScheduleStore = create<ChatScheduleState>((set, get) => ({
  workspace: '',
  plans: new Map(),

  init: async (workspace, instanceId) => {
    if (!workspace) {
      set({ workspace: '', plans: new Map() })
      return
    }
    if (!instance || (instanceId && instanceId !== instance)) {
      instance = instanceId || uuid()
      claims.clear()
      ready = undefined
    }
    ready ??= initChatSchedules(instance).catch(error => {
      ready = undefined
      throw error
    })
    if (get().workspace !== workspace) set({ workspace, plans: new Map() })
    await get().refresh()
  },

  refresh: async () => {
    const { workspace } = get()
    if (!workspace) return
    const sequence = ++refreshSequence
    const claimedAtStart = claimSequence
    let plans: Map<string, ChatSchedule>
    try {
      await ready
      plans = await retryDatabase(() => loadChatSchedules(workspace))
    } catch (error) {
      if (sequence === refreshSequence && workspace === get().workspace) refreshPending = true
      throw error
    }
    if (sequence !== refreshSequence || workspace !== get().workspace) return
    // 快照读取期间有新任务被领取，重新读取，避免覆盖锁或漏掉另一个计划的修改。
    if (claimedAtStart !== claimSequence) return get().refresh()
    refreshPending = false
    set({ plans })
  },

  retryPending: async () => {
    const retries = Array.from(pending.values(), entry => entry.flush())
    if (refreshPending) retries.push(get().refresh())
    // 单个计划的写入失败不能阻止其他到期计划运行。
    const results = await Promise.allSettled(retries)
    for (const result of results) {
      if (result.status === 'rejected') console.warn('Pending schedule update deferred', result.reason)
    }
  },

  save: async (syncId, draft) => {
    const { workspace, plans } = get()
    const sanitized = normalizeSchedule(draft)
    const nextAt = sanitized && nextOccurrence(sanitized, Date.now())
    if (!sanitized || !nextAt || !syncId) throw new Error('Invalid conversation schedule')
    await ready
    if (!workspace || get().workspace !== workspace) throw new Error('WORKSPACE_CHANGED')
    await saveChatSchedule(workspace, syncId, sanitized, nextAt, plans.get(syncId))
    await get().refresh()
  },

  action: async (syncId, action) => {
    const plan = get().plans.get(syncId)
    if (!plan || plan.running) throw new Error('Schedule unavailable')
    const now = Date.now()
    let changed: boolean
    if (action === 'remove') {
      changed = await removeChatSchedule(plan)
    } else {
      if (action === 'skip' && !plan.enabled) throw new Error('Schedule is paused')
      const nextAt = action === 'pause' ? null
        : action === 'skip' ? followingOccurrence(plan, now) : nextOccurrence(plan, now)
      if (action === 'resume' && nextAt === null) throw new Error('Schedule has ended')
      changed = await moveChatSchedule(plan, nextAt, action === 'resume')
    }
    await get().refresh()
    if (!changed) throw new Error('Schedule changed during update')
  },

  claim: async (syncId, manual, preview = false) => {
    const plan = get().plans.get(syncId)
    if (!plan || plan.running) return null
    for (const entry of pending.values()) {
      if (entry.plan.workspace === plan.workspace && entry.plan.syncId === syncId) return null
    }
    const now = Date.now()
    let scheduledAt = now
    let nextAt = plan.nextAt
    if (!manual && !preview) {
      if (!plan.enabled || nextAt === null || nextAt > now) return null
      scheduledAt = nextAt
      const expired = scheduleExpired(plan, now)
      // 即使错过了更早的周期，也不要跳过刚刚到期的这一次。
      if (expired || (plan.missed === 'skip' && now - scheduledAt > gracePeriod)) {
        const recent = expired ? null : followingOccurrence(plan, now - gracePeriod - 1)
        if (recent === null || recent > now) {
          await moveChatSchedule(plan, recent)
          await get().refresh()
          return null
        }
        scheduledAt = recent
      }
      nextAt = followingOccurrence(plan, now)
    }
    const runId = uuid()
    const owner = instance
    const updatedAt = await claimChatSchedule(plan, owner, runId, scheduledAt, nextAt, preview)
    if (updatedAt === null) {
      await get().refresh()
      return null
    }
    const snapshot = { ...plan, running: true, runId, preview, scheduledAt, nextAt, enabled: nextAt !== null, updatedAt }
    if (get().workspace !== plan.workspace || instance !== owner) {
      await settleRun(snapshot, () => releaseChatSchedule(snapshot, plan, owner), get)
      return null
    }
    // 领取成功后立即显示运行状态，不因额外的读取失败而丢失已领取的任务。
    ++claimSequence
    claims.set(runId, { revision: updatedAt, previousRevision: plan.updatedAt, automatic: !manual && !preview })
    set(state => ({ plans: new Map(state.plans).set(syncId, snapshot) }))
    return snapshot
  },

  release: async (plan, previous) => {
    if (!plan.runId) return
    const claim = claims.get(plan.runId)
    if (!claim || claim.revision !== plan.updatedAt || claim.previousRevision !== previous.updatedAt
      || previous.workspace !== plan.workspace || previous.syncId !== plan.syncId) return
    const owner = instance
    await settleRun(plan, () => releaseChatSchedule(plan, previous, owner), get)
  },

  finish: async (plan, outcome) => {
    // 切换工作区后仍需释放原工作区内的那一次运行锁。
    if (!plan.runId) return
    const claim = claims.get(plan.runId)
    if (!claim) return
    await settleRun(plan, () => finishChatSchedule(plan, outcome, claim.automatic), get)
  },
}))

export default useChatScheduleStore
