import { Store } from '@tauri-apps/plugin-store'
import { create } from 'zustand'
import { defaultSchedule, type ScheduleDraft } from './plan'

type Preferences = Pick<ScheduleDraft, 'notify' | 'missed' | 'modelId'>
export const notificationModes = ['new', 'always', 'errors', 'silent'] as const
export const missedRunModes = ['once', 'skip', 'merge'] as const

function preferences(value?: Partial<Preferences>): Preferences {
  const defaults = defaultSchedule()
  return {
    notify: notificationModes.find(mode => mode === value?.notify) ?? defaults.notify,
    missed: missedRunModes.find(mode => mode === value?.missed) ?? defaults.missed,
    modelId: typeof value?.modelId === 'string' ? value.modelId.trim() || undefined : undefined,
  }
}

export const useSchedulePreferences = create<Preferences>(() => preferences())

// Schedules and their model choices are local to this device. Keep them out of
// store.json, which can be synchronized across installations.
let loading: Promise<Store> | undefined
async function loadPreferences() {
  const store = await Store.load('chat-schedule-preferences.json', { autoSave: false })
  useSchedulePreferences.setState(preferences(await store.get<Preferences>('defaults')))
  return store
}

function getStore() {
  loading ??= loadPreferences().catch(error => {
    loading = undefined
    throw error
  })
  return loading
}

export async function initSchedulePreferences(): Promise<void> {
  try {
    await getStore()
  } catch (error) {
    console.warn('Unable to load schedule defaults', error)
  }
}

let pending = Promise.resolve()

export function saveSchedulePreference(key: keyof Preferences, value: string): Promise<void> {
  const write = pending.then(async () => {
    const store = await getStore()
    const next = preferences({ ...useSchedulePreferences.getState(), [key]: value })
    await store.set('defaults', next)
    await store.save()
    useSchedulePreferences.setState(next)
  })
  pending = write.catch(() => undefined)
  return write
}

/** Apply only when creating a new draft, before any explicit overrides. */
export function withScheduleDefaults(draft: ScheduleDraft): ScheduleDraft {
  const { notify, missed, modelId } = useSchedulePreferences.getState()
  return { ...draft, notify, missed, modelId: draft.modelId || modelId }
}
