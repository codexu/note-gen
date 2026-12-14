export interface ScheduleDraft {
  prompt: string
  frequency: 'once' | 'interval' | 'daily' | 'weekdays' | 'weekly' | 'monthly'
  time: string
  date?: string
  intervalHours?: number
  weekdays?: number[]
  monthDay?: number
  endDate?: string
  stopWhen?: string
  requireWeb?: boolean
  readWorkspace?: boolean
  modelId?: string
  folder?: string
  fileName?: string
  templatePath?: string
  notify: 'new' | 'always' | 'errors' | 'silent'
  missed: 'once' | 'skip' | 'merge'
}

export interface ScheduleOutcome {
  status: 'completed' | 'empty' | 'failed' | 'stopped'
  summary: string
  pause?: boolean
}

export interface ChatSchedule extends ScheduleDraft {
  workspace: string
  syncId: string
  enabled: boolean
  nextAt: number | null
  lastAt?: number
  lastSuccessAt?: number
  lastStatus?: ScheduleOutcome['status']
  lastSummary?: string
  failures: number
  running: boolean
  updatedAt: number
  runId?: string
  scheduledAt?: number
  preview?: boolean
}

export function defaultSchedule(prompt = ''): ScheduleDraft {
  return {
    prompt, frequency: 'daily', time: '09:00', intervalHours: 1, weekdays: [1], monthDay: 1,
    notify: 'new', missed: 'once',
  }
}

const hour = 3_600_000
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/

function localDate(date?: string) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const [year, month, day] = date.split('-').map(Number)
  const result = new Date(year, month - 1, day)
  return result.getFullYear() === year && result.getMonth() === month - 1 && result.getDate() === day
    ? result : null
}

function allowedPath(path: string) {
  return !/[\\:\x00-\x1f]/.test(path)
    && path.split('/').every(part => part.trim() && part.trim() !== '.' && part.trim() !== '..')
}

// 只保留用户可编辑的选项，禁止复制运行锁、历史记录或无效路径到新计划。
export function normalizeSchedule(value: unknown): ScheduleDraft | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { prompt, frequency, time, date, intervalHours, weekdays, monthDay, endDate, stopWhen, requireWeb, readWorkspace, modelId,
    folder, fileName, templatePath, notify, missed } = value as Partial<ScheduleDraft>
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32_000
    || !frequency || !['once', 'interval', 'daily', 'weekdays', 'weekly', 'monthly'].includes(frequency)
    || !notify || !['new', 'always', 'errors', 'silent'].includes(notify)
    || !missed || !['once', 'skip', 'merge'].includes(missed)
    || typeof time !== 'string' || !timePattern.test(time)) return null
  const draft: ScheduleDraft = { prompt: prompt.trim(), frequency, time, notify, missed }
  if (frequency === 'once') {
    if (typeof date !== 'string' || !localDate(date)) return null
    draft.date = date
  } else if (frequency === 'interval') {
    if (!intervalHours || !Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 8760) return null
    draft.intervalHours = intervalHours
  } else if (frequency === 'weekly') {
    if (!Array.isArray(weekdays) || !weekdays.length
      || !weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) return null
    draft.weekdays = [...new Set(weekdays)].sort((a, b) => a - b)
  } else if (frequency === 'monthly') {
    if (!monthDay || !Number.isInteger(monthDay) || monthDay < -1 || monthDay > 31) return null
    draft.monthDay = monthDay
  }
  if (endDate !== undefined && endDate !== '') {
    if (typeof endDate !== 'string' || !localDate(endDate)) return null
    draft.endDate = endDate
  }
  if (stopWhen !== undefined && (typeof stopWhen !== 'string' || stopWhen.length > 500)) return null
  if (stopWhen?.trim()) draft.stopWhen = stopWhen.trim()
  if (requireWeb !== undefined && typeof requireWeb !== 'boolean') return null
  if (readWorkspace !== undefined && typeof readWorkspace !== 'boolean') return null
  if (requireWeb) draft.requireWeb = true
  if (readWorkspace) draft.readWorkspace = true
  if (modelId !== undefined && typeof modelId !== 'string') return null
  if (modelId?.trim()) draft.modelId = modelId.trim()
  if (folder !== undefined) {
    if (typeof folder !== 'string' || (folder !== '' && !allowedPath(folder))) return null
    draft.folder = folder
    if (fileName !== undefined && fileName !== '') {
      if (typeof fileName !== 'string' || !allowedPath(fileName) || /[/"<>|?*]/.test(fileName)) return null
      draft.fileName = fileName.trim()
    }
    if (templatePath !== undefined && templatePath !== '') {
      if (typeof templatePath !== 'string' || !allowedPath(templatePath)) return null
      draft.templatePath = templatePath
    }
  }
  return draft
}

export function scheduleExpired(draft: ScheduleDraft, now: number) {
  if (!draft.endDate) return false
  const end = localDate(draft.endDate)
  return !end || now > end.setHours(23, 59, 59, 999)
}

// 日历计划始终使用本机墙钟时间。按日历日递进，避免夏令时切换后偏移一小时。
export function nextOccurrence(draft: ScheduleDraft, after: number): number | null {
  const start = new Date(after)
  if (!Number.isFinite(start.getTime())) return null
  const next = (at: number) => at > after && !scheduleExpired(draft, at) ? at : null
  if (draft.frequency === 'interval') {
    const n = draft.intervalHours
    return n && Number.isInteger(n) && n > 0 && n <= 8760 ? next(after + n * hour) : null
  }
  if (!timePattern.test(draft.time)) return null
  const [hours, minutes] = draft.time.split(':').map(Number)
  if (draft.frequency === 'once') {
    const date = localDate(draft.date)
    return date ? next(date.setHours(hours, minutes, 0, 0)) : null
  }
  const year = start.getFullYear()
  const month = start.getMonth()
  if (draft.frequency === 'monthly') {
    const day = draft.monthDay
    if (!day || !Number.isInteger(day) || day < -1 || day > 31) return null
    // 指定 31 日时跳过小月，只有 -1 才表示月末。
    for (let offset = 0; offset <= 2; offset++) {
      const lastDay = new Date(year, month + offset + 1, 0).getDate()
      if (day > lastDay) continue
      const at = new Date(year, month + offset, day === -1 ? lastDay : day, hours, minutes).getTime()
      if (at > after) return next(at)
    }
    return null
  }
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(year, month, start.getDate() + offset, hours, minutes)
    const day = date.getDay()
    if (draft.frequency === 'daily' || (draft.frequency === 'weekdays' && day >= 1 && day <= 5)
      || (draft.frequency === 'weekly' && draft.weekdays?.includes(day))) {
      if (date.getTime() > after) return next(date.getTime())
    }
  }
  return null
}

export function validateSchedule(draft: ScheduleDraft, now = Date.now()): boolean {
  const plan = normalizeSchedule(draft)
  return plan !== null && nextOccurrence(plan, now) !== null
}

// 错过多个周期仅领取一次。按小时重复时从原计划时间推算，避免每次轮询产生累积误差。
export function followingOccurrence(plan: ChatSchedule, now: number) {
  const due = plan.nextAt
  if (due === null) return null
  if (plan.frequency !== 'interval' || !plan.intervalHours) return nextOccurrence(plan, Math.max(due, now))
  const period = plan.intervalHours * hour
  const elapsed = Math.max(0, Math.floor((now - due) / period))
  return nextOccurrence(plan, due + elapsed * period)
}
