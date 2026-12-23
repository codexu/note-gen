'use client'

import { useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { toast } from 'sonner'
import { getAllConversations, getConversationBySyncId } from '@/db/conversations'
import { remapSchedulePaths } from '@/db/chat-schedules'
import emitter, { type Events } from '@/lib/emitter'
import { isMobileDevice } from '@/lib/check'
import { getWorkspacePath } from '@/lib/workspace'
import { getSkillWorkspaceIdentity } from '@/lib/skills/runtime'
import { agentSessionManager } from '@/lib/agent/agent-session-manager'
import { notifyAgentInBackground } from '@/lib/agent/approval-notification'
import { registerScheduleRunner } from '@/lib/chat-schedule/commands'
import { initSchedulePreferences } from '@/lib/chat-schedule/preferences'
import type { ScheduledTurn } from '@/lib/chat-schedule/turn'
import { verifyResponseNote } from '@/lib/chat-ui/response-host'
import useChatScheduleStore from '@/stores/chat-schedule'
import useChatStore from '@/stores/chat'
import useSettingStore from '@/stores/setting'
import { useSidebarStore } from '@/stores/sidebar'

const schedules = useChatScheduleStore.getState
const active = new Set<string>()

/** Lives above the editor/chat panes so hiding a panel doesn't stop the clock. */
export function ChatScheduleRuntime() {
  const workspacePath = useSettingStore(state => state.workspacePath)
  const t = useTranslations()
  const router = useRouter()

  useEffect(() => {
    const windowHandle = getCurrentWindow()
    if (windowHandle.label !== 'main') return
    const mobile = isMobileDevice()
    let disposed = false
    let checking = false
    let workspace = ''
    let unregister: (() => void) | undefined
    let unlisten: (() => void) | undefined
    let moves = Promise.resolve()
    const onMove = ({ oldPath, newPath }: Events['editor-navigation-path-moved']) => {
      if (!workspace || !oldPath || !newPath || oldPath === newPath || !schedules().plans.size) return
      moves = moves.then(async () => {
        if (disposed || workspace !== schedules().workspace || getSkillWorkspaceIdentity(await getWorkspacePath()) !== workspace) return
        if (await remapSchedulePaths(workspace, oldPath, newPath)) await schedules().refresh()
      }).catch(error => console.error('Unable to update scheduled note paths:', error))
    }

    async function open(turn: ScheduledTurn) {
      try {
        if (getSkillWorkspaceIdentity(await getWorkspacePath()) !== turn.plan.workspace) throw new Error('WORKSPACE_CHANGED')
        if (turn.record.notePath) {
          const path = await verifyResponseNote(turn.record.notePath)
          const { default: articles } = await import('@/stores/article')
          if (getSkillWorkspaceIdentity(await getWorkspacePath()) !== turn.plan.workspace) throw new Error('WORKSPACE_CHANGED')
          await articles.getState().setActiveFilePath(path, true, { createIfMissing: false, tabOpenMode: mobile ? undefined : 'regular' })
          if (!mobile) await useSidebarStore.getState().showCenterPanel()
          if (mobile) router.replace('/mobile/writing')
          else router.push('/core/main')
        } else {
          const target = await getConversationBySyncId(turn.plan.syncId)
          const state = useChatStore.getState()
          if (!target || state.isTemporaryConversation || (!state.currentConversationId && state.loading)) {
            toast.info(t('scheduleRun.useHistory'))
            return
          }
          if (state.currentConversationId !== target.id) await state.switchConversation(target.id)
          if (!mobile && !useSidebarStore.getState().rightSidebarVisible) await useSidebarStore.getState().toggleRightSidebar()
          if (mobile) router.replace('/mobile/chat')
          else router.push('/core/main')
        }
      } catch {
        toast.error(t('record.chat.history.openFailed'))
      }
    }

    function notify(turn: ScheduledTurn) {
      const { plan, record, conversation } = turn
      if (disposed || schedules().workspace !== plan.workspace || record.status === 'stopped') return
      const error = record.status === 'failed'
      if (!record.manual && (plan.notify === 'silent' || (plan.notify === 'errors' && !error)
        || (plan.notify === 'new' && record.status === 'empty'))) return
      const status = error && !record.preview && plan.failures >= 2 ? 'autoPaused'
        : record.goalReached && !record.preview ? 'goalReached'
          : record.preview && !error ? 'previewDone' : record.status
      const body = t(`scheduleRun.${status}`)
      const title = conversation.title
      const show = error ? toast.error : toast.success
      show(title, {
        description: record.notePath ? t('scheduleRun.saved', { path: record.notePath }) : body,
        action: { label: t(record.notePath ? 'scheduleRun.openNote' : 'scheduleRun.openChat'), onClick: () => void open(turn) },
      })
      if (!record.manual) void notifyAgentInBackground({ title, body })
    }

    async function launch(syncId: string, manual: boolean, preview: boolean) {
      if (disposed || schedules().workspace !== workspace || active.has(syncId)) {
        if (manual) throw new Error('SCHEDULE_BUSY')
        return
      }
      active.add(syncId)
      try {
        const [conversation, { runScheduledChat }] = await Promise.all([
          getConversationBySyncId(syncId), import('@/app/core/main/chat/chat-send'),
        ])
        if (disposed || !conversation || conversation.archivedAt || workspace !== schedules().workspace
          || getSkillWorkspaceIdentity(await getWorkspacePath()) !== workspace
          || agentSessionManager.get('conversation:' + conversation.id)?.isStreaming) {
          if (manual) throw new Error('SCHEDULE_UNAVAILABLE')
          return
        }
        const previous = schedules().plans.get(syncId)
        if (!previous) throw new Error('SCHEDULE_UNAVAILABLE')
        const plan = await schedules().claim(syncId, manual, preview)
        if (!plan) {
          if (manual) throw new Error('SCHEDULE_UNAVAILABLE')
          return
        }
        // A person may have sent a message while the SQLite claim was in
        // flight. Release it without consuming a one-off run or counting a failure.
        if (disposed || workspace !== schedules().workspace
          || agentSessionManager.get('conversation:' + conversation.id)?.isStreaming) {
          await schedules().release(plan, previous)
          if (manual) throw new Error('SCHEDULE_BUSY')
          return
        }
        const turn: ScheduledTurn = {
          plan, conversation, summary: '',
          record: { startedAt: Date.now(), status: 'running', manual, preview },
        }
        try {
          await runScheduledChat(turn, t, mobile)
        } catch (error) {
          console.error('Could not start scheduled chat:', error)
        } finally {
          if (turn.record.status === 'running') {
            turn.record.status = 'failed'
            turn.summary = t('scheduleRun.failed')
          }
          await schedules().finish(plan, { status: turn.record.status, summary: turn.summary, pause: turn.record.goalReached })
        }
        notify(turn)
      } finally {
        active.delete(syncId)
      }
    }

    async function check() {
      if (disposed || checking || (mobile && document.hidden)) return
      checking = true
      try {
        if (!unregister) {
          const identity = getSkillWorkspaceIdentity(await getWorkspacePath())
          if (disposed) return
          await Promise.all([schedules().init(identity), initSchedulePreferences()])
          if (disposed) return
          workspace = identity
          unregister = registerScheduleRunner(launch)
        }
        await schedules().retryPending()
        await moves
        if (disposed || workspace !== schedules().workspace) return
        const due = [...schedules().plans.values()].filter(plan =>
          plan.enabled && !plan.running && plan.nextAt !== null && plan.nextAt <= Date.now()
          && (!plan.requireWeb || navigator.onLine))
        if (!due.length || active.size >= 2) return
        const chats = new Map((await getAllConversations()).map(chat => [chat.syncId, chat]))
        if (disposed || workspace !== schedules().workspace) return
        let stale = false
        for (const plan of due.sort((a, b) => (a.nextAt ?? 0) - (b.nextAt ?? 0))) {
          if (active.size >= 2) break
          const target = chats.get(plan.syncId)
          if (!target || target.archivedAt) {
            stale = true
            continue
          }
          if (agentSessionManager.get('conversation:' + target.id)?.isStreaming) continue
          void launch(plan.syncId, false, false).catch(error => console.error('Failed scheduled run:', error))
        }
        if (stale) await schedules().refresh()
      } catch (error) {
        console.error('Unable to check scheduled conversations:', error)
      } finally {
        checking = false
      }
    }

    const wake = () => void check()
    void windowHandle.listen('chat-schedule-tick', wake).then(stop => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(error => console.warn('Schedule tick unavailable:', error))
    // A foreground timer also covers mobile and wake from sleep without a native event.
    const timer = window.setInterval(wake, 30_000)
    emitter.on('editor-navigation-path-moved', onMove)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('focus', wake)
    window.addEventListener('online', wake)
    wake()
    return () => {
      disposed = true
      unlisten?.()
      unregister?.()
      emitter.off('editor-navigation-path-moved', onMove)
      window.clearInterval(timer)
      window.removeEventListener('focus', wake)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [workspacePath, t, router])
  return null
}
