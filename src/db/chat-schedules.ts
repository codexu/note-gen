import { db } from './index'
import { followingOccurrence, normalizeSchedule, type ChatSchedule, type ScheduleDraft, type ScheduleOutcome } from '@/lib/chat-schedule/plan'

// 计划只存在本机。会话属于账户，而计划还需绑定发起时的工作区。
let initialization: Promise<void> | undefined

async function createScheduleTable() {
  await db.execute(`create table if not exists chat_schedules (
    workspace text not null, syncId text not null, draft text not null,
    enabled integer not null, nextAt integer, updatedAt integer not null,
    lastAt integer, lastSuccessAt integer, lastStatus text, lastSummary text,
    failures integer not null default 0,
    runId text, runOwner text, scheduledAt integer, preview integer not null default 0,
    primary key (workspace, syncId)
  )`)
  // 同步或另一个窗口也可能归档后立即恢复。不能等下一次轮询才暂停。
  await db.execute(`create trigger if not exists pause_archived_chat_schedules
    after update of archivedAt on conversations when new.archivedAt is not null
    begin
      update chat_schedules set enabled = 0, nextAt = null, updatedAt = max(updatedAt + 1, new.archivedAt)
      where syncId = new.syncId and (enabled = 1 or runId is not null);
    end`)
  await db.execute(`create trigger if not exists cleanup_deleted_chat_schedules
    after delete on conversations begin
      delete from chat_schedules where syncId = old.syncId;
    end`)
}

// An empty chat with a saved schedule (even in another workspace) is not a disposable draft.
export async function hasChatSchedule(syncId: string, runningOnly = false) {
  const tables = await db.select<unknown[]>("select 1 from sqlite_master where type = 'table' and name = 'chat_schedules'")
  if (!tables.length) return false
  const rows = await db.select<unknown[]>(
    `select 1 from chat_schedules where syncId = $1 ${runningOnly ? 'and runId is not null' : ''} limit 1`, [syncId],
  )
  return rows.length > 0
}

// Follow moves made in the editor without resetting cadence, re-enabling paused
// plans, or overwriting a concurrently edited draft.
export async function remapSchedulePaths(workspace: string, oldPath: string, newPath: string) {
  const remap = (path?: string) => path && (path === oldPath || path.startsWith(oldPath + '/'))
    ? newPath + path.slice(oldPath.length) : path
  const plans = await loadChatSchedules(workspace)
  let changed = false
  for (const plan of plans.values()) {
    const folder = remap(plan.folder)
    const templatePath = remap(plan.templatePath)
    if (folder === plan.folder && templatePath === plan.templatePath) continue
    const draft = normalizeSchedule({ ...plan, folder, templatePath })
    if (!draft) continue
    const result = await db.execute(`update chat_schedules set draft = $1, updatedAt = max(updatedAt + 1, $2)
      where workspace = $3 and syncId = $4 and draft = $5`,
      [JSON.stringify(draft), Date.now(), workspace, plan.syncId, JSON.stringify(normalizeSchedule(plan))])
    changed ||= result.rowsAffected === 1
  }
  return changed
}

export async function initChatSchedules(instance: string) {
  initialization ??= createScheduleTable().catch(error => {
    initialization = undefined
    throw error
  })
  await initialization
  // 只有主窗口负责调度。等待用户授权可能很久，不能仅凭运行时长判断崩溃。
  // 自动任务已在领取时推进下次时间，进程中断后不重复提交同一次请求。
  await db.execute(`update chat_schedules set
    lastStatus = case when preview = 1 then lastStatus else 'stopped' end,
    lastSummary = case when preview = 1 then lastSummary else null end,
    lastAt = case when preview = 1 then lastAt else updatedAt end,
    runId = null, runOwner = null, scheduledAt = null, preview = 0, updatedAt = max(updatedAt + 1, $1)
    where runId is not null and runOwner is not $2`, [Date.now(), instance])
}

interface ScheduleRow {
  workspace: string
  syncId: string
  draft: string
  enabled: number
  nextAt: number | null
  updatedAt: number
  failures: number
  lastAt: number | null
  lastSuccessAt: number | null
  lastStatus: ScheduleOutcome['status'] | null
  lastSummary: string | null
  runId: string | null
  scheduledAt: number | null
  preview: number
}

const activeConversation = 'exists (select 1 from conversations where syncId = $2 and archivedAt is null)'

function validTime(time: number | null): time is number {
  return time !== null && Number.isSafeInteger(time) && time > 0 && time <= 8.64e15
}

export async function loadChatSchedules(workspace: string): Promise<Map<string, ChatSchedule>> {
  await db.execute(`update chat_schedules set enabled = 0, nextAt = null, updatedAt = max(updatedAt + 1, $1)
    where enabled = 1 and not exists (
      select 1 from conversations c where c.syncId = chat_schedules.syncId and c.archivedAt is null
    )`, [Date.now()])
  const rows = await db.select<ScheduleRow[]>(`select s.* from chat_schedules s
    join conversations c on c.syncId = s.syncId where s.workspace = $1`, [workspace])
  const plans = new Map<string, ChatSchedule>()
  for (const row of rows) {
    let draft: ScheduleDraft | null
    try {
      draft = normalizeSchedule(JSON.parse(row.draft))
    } catch {
      continue
    }
    if (!draft || !validTime(row.updatedAt) || !Number.isSafeInteger(row.failures) || row.failures < 0
      || (row.enabled !== 0 && row.enabled !== 1)
      || (row.enabled === 1 ? !validTime(row.nextAt) : row.nextAt !== null)) continue
    plans.set(row.syncId, {
      ...draft, workspace, syncId: row.syncId, enabled: row.enabled === 1,
      nextAt: row.nextAt, updatedAt: row.updatedAt, failures: row.failures,
      lastAt: validTime(row.lastAt) ? row.lastAt : undefined,
      lastSuccessAt: validTime(row.lastSuccessAt) ? row.lastSuccessAt : undefined,
      lastStatus: row.lastStatus && ['completed', 'empty', 'failed', 'stopped'].includes(row.lastStatus) ? row.lastStatus : undefined,
      lastSummary: typeof row.lastSummary === 'string' ? row.lastSummary.slice(0, 2000) : undefined,
      running: row.runId !== null, runId: row.runId ?? undefined,
      scheduledAt: row.scheduledAt ?? undefined, preview: row.preview === 1,
    })
  }
  return plans
}

export async function saveChatSchedule(workspace: string, syncId: string, draft: ScheduleDraft, nextAt: number, previous?: ChatSchedule) {
  const changedTask = previous && (draft.prompt !== previous.prompt || !!draft.readWorkspace !== !!previous.readWorkspace
    || !!draft.requireWeb !== !!previous.requireWeb || draft.modelId !== previous.modelId)
  const result = await db.execute(`insert into chat_schedules(workspace, syncId, draft, enabled, nextAt, updatedAt)
    select $1, $2, $3, 1, $4, $5 where ${activeConversation} and
      ($6 is null or exists (select 1 from chat_schedules where workspace = $1 and syncId = $2 and updatedAt = $6))
    on conflict(workspace, syncId) do update set draft = excluded.draft, enabled = 1, failures = 0,
      lastSuccessAt = case when $7 then null else lastSuccessAt end,
      lastSummary = case when $7 then null else lastSummary end,
      lastAt = case when $7 then null else lastAt end, lastStatus = case when $7 then null else lastStatus end,
      nextAt = excluded.nextAt, updatedAt = max(chat_schedules.updatedAt + 1, excluded.updatedAt)
    where chat_schedules.runId is null and chat_schedules.updatedAt = $6`,
    [workspace, syncId, JSON.stringify(draft), nextAt, Date.now(), previous?.updatedAt ?? null, changedTask ? 1 : 0])
  if (!result.rowsAffected) throw new Error('Schedule is running or conversation is unavailable')
}

const idlePlan = 'workspace = $1 and syncId = $2 and updatedAt = $3 and runId is null'

export async function removeChatSchedule(plan: ChatSchedule) {
  const result = await db.execute(`delete from chat_schedules where ${idlePlan}`,
    [plan.workspace, plan.syncId, plan.updatedAt])
  return result.rowsAffected === 1
}

export async function moveChatSchedule(plan: ChatSchedule, nextAt: number | null, resume = false) {
  const result = await db.execute(`update chat_schedules set
    enabled = $4 is not null, nextAt = $4, failures = case when $5 then 0 else failures end,
    updatedAt = max(updatedAt + 1, $6)
    where ${idlePlan} and ($4 is null or ${activeConversation})`,
    [plan.workspace, plan.syncId, plan.updatedAt, nextAt, resume ? 1 : 0, Date.now()])
  return result.rowsAffected === 1
}

// 一次带版本条件的 UPDATE 同时锁定本次执行、推进日程。并发领取只会有一方成功。
export async function claimChatSchedule(
  plan: ChatSchedule, owner: string, runId: string, scheduledAt: number, nextAt: number | null, preview: boolean,
) {
  const updatedAt = Math.max(plan.updatedAt + 1, Date.now())
  const result = await db.execute(`update chat_schedules set
    runOwner = $4, runId = $5, scheduledAt = $6, preview = $7,
    nextAt = $8, enabled = $8 is not null, updatedAt = $9
    where ${idlePlan} and ${activeConversation}`,
    [plan.workspace, plan.syncId, plan.updatedAt, owner, runId, scheduledAt, preview ? 1 : 0, nextAt, updatedAt])
  return result.rowsAffected === 1 ? updatedAt : null
}

const release = `runId = null, runOwner = null, scheduledAt = null, preview = 0, updatedAt = max(updatedAt + 1, $4)`
const match = 'workspace = $1 and syncId = $2 and runId = $3'

// 会话在领取后变忙，尚未发出请求。归档或其他写入改变了版本时，只解锁，不恢复日程。
export async function releaseChatSchedule(plan: ChatSchedule, previous: ChatSchedule, owner: string) {
  if (!plan.runId || plan.workspace !== previous.workspace || plan.syncId !== previous.syncId) return
  const unchanged = `updatedAt = $6 and ${activeConversation}`
  await db.execute(`update chat_schedules set ${release},
    enabled = case when ${unchanged} then $7 else enabled end,
    nextAt = case when ${unchanged} then $8 else nextAt end
    where ${match} and runOwner = $5`,
    [plan.workspace, plan.syncId, plan.runId, Date.now(), owner, plan.updatedAt, previous.enabled ? 1 : 0, previous.nextAt])
}

export async function finishChatSchedule(plan: ChatSchedule, outcome: ScheduleOutcome, automatic: boolean) {
  if (!plan.runId) return
  const now = Date.now()
  const args = [plan.workspace, plan.syncId, plan.runId, now]
  if (plan.preview) {
    await db.execute(`update chat_schedules set ${release} where ${match} and preview = 1`, args)
    return
  }
  const failed = outcome.status === 'failed'
  const pause = outcome.pause || (failed && plan.failures >= 2)
  // 跨越一个或多个周期的自动执行合并这些时段，保持原时间基准，避免完成后立即连跑。
  const advance = automatic && plan.nextAt !== null && plan.nextAt <= now
  const nextAt = advance ? followingOccurrence(plan, now) : plan.nextAt
  await db.execute(`update chat_schedules set ${release},
    lastAt = $4, lastStatus = $5, lastSummary = $6,
    lastSuccessAt = case when $5 in ('completed', 'empty') then $4 else lastSuccessAt end,
    failures = case when $5 = 'failed' then failures + 1 when $5 = 'stopped' then failures else 0 end,
    enabled = case when $7 then 0 when updatedAt = $8 then $9 is not null else enabled end,
    nextAt = case when $7 then null when updatedAt = $8 then $9 else nextAt end
    where ${match} and preview = 0`,
    [...args, outcome.status, outcome.summary.slice(0, 2000), pause ? 1 : 0, advance ? plan.updatedAt : null, nextAt])
}
