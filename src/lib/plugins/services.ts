import { create } from 'zustand'
import { PluginError, type PluginJsonValue, type PluginPermissionName } from '@notegen/plugin-api'
import { executePluginCommand, getPluginCommands } from './command-registry'
import { getPluginManifestFingerprint, type InstalledPlugin } from './internal-types'
import { usePluginStore } from '@/stores/plugins'

const permissions = {
  task: 'tasks.schedule', message: 'chat.message.read', context: 'chat.context.provide',
} as const
type Kind = keyof typeof permissions
type TaskState = {
  enabled: boolean
  interval: number
  next: number
  last?: number
  runId?: string
  failures: number
  error?: string
  checkpoint: PluginJsonValue
  pending: number
}
export interface PluginService {
  kind: Kind
  command: string
  title: string
  description?: string
  pluginId: string
  workspace: string
  signal: AbortSignal
  guard: () => Promise<void>
  key: string
  task?: TaskState
  running?: boolean
  cancelled?: boolean
}

export const useServices = create<{ items: PluginService[] }>(() => ({ items: [] }))
const activeTasks = new Map<string, PluginService>()
const taskPrefix = 'notegen.plugin.schedule:'
const refresh = () => useServices.setState(state => ({ items: [...state.items] }))
const stateKey = (item: PluginService) => taskPrefix + item.key

function scheduleScope(key: string) {
  try {
    const parts: unknown = JSON.parse(key.slice(taskPrefix.length))
    if (Array.isArray(parts) && parts.length === 5 && parts.every(part => typeof part === 'string')) return parts as string[]
  } catch { /* Ignore invalid local preferences. */ }
  return []
}

export function clearSchedules(pluginId: string, workspace?: string) {
  for (const item of useServices.getState().items) {
    if (item.pluginId === pluginId && item.task && (!workspace || item.workspace === workspace)) {
      item.cancelled = true
      item.task.enabled = false
      item.task.checkpoint = null
      delete item.task.runId
    }
  }
  refresh()
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(taskPrefix)) continue
    const [id, scope] = scheduleScope(key)
    if (id === pluginId && (!workspace || workspace === scope)) localStorage.removeItem(key)
  }
}

export function currentService(item: PluginService) {
  const state = usePluginStore.getState()
  return !item.signal.aborted && item.workspace === state.currentWorkspaceId && state.isEnabled(item.pluginId)
    && state.getWorkspaceState(item.pluginId)?.permissions[permissions[item.kind]]?.granted === true
    && useServices.getState().items.includes(item)
}

function persist(item: PluginService) {
  if (!currentService(item)) return
  localStorage.setItem(stateKey(item), JSON.stringify(item.task))
  refresh()
}
export function pauseTask(item: PluginService) {
  if (!item.task) return
  item.task.enabled = false
  item.cancelled = true
  persist(item)
}

export function taskRunning(pluginId: string) { return activeTasks.has(pluginId) }
export function taskCancelled(pluginId: string) { return activeTasks.get(pluginId)?.cancelled }

export async function runTask(item: PluginService) {
  const task = item.task
  if (!task || !currentService(item) || taskRunning(item.pluginId)) return
  item.running = true
  item.cancelled = false
  activeTasks.set(item.pluginId, item)
  try {
    await item.guard()
    if (item.cancelled || !currentService(item)) return
    task.enabled = true
    task.runId ??= crypto.randomUUID()
    task.last = Date.now()
    task.next = Date.now() + task.interval
    persist(item)
    const result = await executePluginCommand(item.command, { runId: task.runId, checkpoint: task.checkpoint })
    await item.guard()
    if (!currentService(item) || item.cancelled) return
    if (result !== undefined && (!result || typeof result !== 'object' || Array.isArray(result))) {
      throw new PluginError('InvalidPath', 'Invalid task result')
    }
    const data = (result ?? {}) as Record<string, PluginJsonValue>
    if (JSON.stringify(data).length > 8192) throw new PluginError('QuotaExceeded', 'Task checkpoint too large')
    task.checkpoint = data.checkpoint ?? null
    task.pending = typeof data.pending === 'number' && Number.isSafeInteger(data.pending) ? Math.max(0, data.pending) : 0
    task.enabled = data.pause !== true
    task.failures = 0
    task.error = data.pause ? 'ReviewRequired' : undefined
    if (typeof data.retryAfterMs === 'number') {
      task.next = Date.now() + Math.max(60_000, Math.min(86_400_000, data.retryAfterMs))
    } else {
      delete task.runId
      task.next = Date.now() + (task.pending ? 60_000 : task.interval)
    }
  } catch (error) {
    if (item.cancelled || !currentService(item)) return
    task.error = error instanceof PluginError ? error.code : 'RuntimeFailure'
    task.failures++
    if (task.failures >= 5 || !['RuntimeFailure', 'Timeout'].includes(task.error)) task.enabled = false
    task.next = Date.now() + Math.min(task.interval, 60_000 * 2 ** task.failures)
  } finally {
    activeTasks.delete(item.pluginId)
    item.running = false
    try { persist(item) } catch { task.enabled = false; task.error = 'NoSpace'; refresh() }
  }
}

export function registerService(kind: Kind, plugin: InstalledPlugin, workspace: string, signal: AbortSignal,
  params: Record<string, unknown>, authorize: (permission: PluginPermissionName) => Promise<void>) {
  const { command, intervalMinutes } = params
  const pluginId = plugin.manifest.id
  const declaration = getPluginCommands().find(c => c.pluginId === pluginId && c.id === command)
  if (!declaration || typeof command !== 'string') throw new PluginError('PermissionDenied', 'Declare a command owned by this plugin')
  if (signal.aborted) throw new PluginError('Cancelled', 'Stopped')
  const key = JSON.stringify([pluginId, workspace, getPluginManifestFingerprint(plugin), kind, command])
  const existing = useServices.getState().items.filter(item => item.signal === signal)
  if (existing.length >= 12 || existing.some(item => item.command === command)) throw new PluginError('Conflict', 'Duplicate or excessive registrations')
  const item: PluginService = {
    command, title: declaration.title, description: declaration.description || declaration.pluginDescription,
    workspace, pluginId, kind, key, signal,
    guard: () => authorize(permissions[kind]),
  }
  if (kind === 'task') {
    if (typeof intervalMinutes !== 'number' || !Number.isInteger(intervalMinutes) || intervalMinutes < 15 || intervalMinutes > 43_200) {
      throw new PluginError('InvalidPath', 'Task interval must be 15–43200 minutes')
    }
    const interval = intervalMinutes * 60_000
    // Retire previous builds, including when rolling back to an older binary.
    const fingerprint = getPluginManifestFingerprint(plugin)
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(taskPrefix)) continue
      const [id, scope, build] = scheduleScope(name)
      if (id === pluginId && scope === workspace && build !== fingerprint) localStorage.removeItem(name)
    }
    const saved = localStorage.getItem(stateKey(item))
    let previous: TaskState | undefined
    try {
      if (saved && saved.length < 16384) previous = JSON.parse(saved) as TaskState
    } catch { localStorage.removeItem(stateKey(item)) }
    item.task = previous?.interval === interval && typeof previous.enabled === 'boolean'
      && Number.isSafeInteger(previous.next) && Number.isSafeInteger(previous.failures)
      && Number.isSafeInteger(previous.pending) && previous.checkpoint !== undefined ? previous : { interval, enabled: false, next: 0, failures: 0, pending: 0, checkpoint: null }
    const timer = setInterval(() => {
      if (item.task?.enabled && item.task.next <= Date.now() && navigator.onLine) void runTask(item)
    }, 15_000)
    signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  }
  useServices.setState(state => ({ items: [...state.items, item] }))
  signal.addEventListener('abort', () => {
    item.cancelled = true
    useServices.setState(state => ({ items: state.items.filter(entry => entry !== item) }))
  }, { once: true })
}

export interface MessageText { id: number; role: 'user' | 'system'; messageType: string; text: string }
const issued = new Map<string, { service: PluginService; read: () => MessageText | null; until: number }>()

export async function dispatchMessage(service: PluginService, read: () => MessageText | null) {
  await service.guard()
  if (!currentService(service) || !read()) throw new PluginError('StaleRevision', 'Message changed')
  const token = crypto.randomUUID()
  issued.set(token, { service, read, until: Date.now() + 15_000 })
  try { await executePluginCommand(service.command, { token }) } finally { issued.delete(token) }
}

export function consumeMessage(token: string, signal?: AbortSignal) {
  const action = issued.get(token)
  if (!action || !signal || signal !== action.service.signal || !currentService(action.service)) {
    throw new PluginError('PermissionDenied', 'A current message action is required')
  }
  issued.delete(token)
  const result = action.read()
  if (!result || Date.now() > action.until) throw new PluginError('StaleRevision', 'Message changed')
  if (result.text.length > 20_000) throw new PluginError('QuotaExceeded', 'Message too long')
  return result
}
