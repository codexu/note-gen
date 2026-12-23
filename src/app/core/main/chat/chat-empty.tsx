'use client'

import { useNow, useFormatter, useTranslations } from 'next-intl'
import useChatStore from '@/stores/chat'
import { useMemo, useState } from 'react'
import { FileEdit, FileText, Lightbulb, ArrowRight, MessageCircle, MessageSquareDashed } from 'lucide-react'
import { toast } from 'sonner'
import { ConversationHistory } from './conversation-history'
import { ConversationRow, taskGroup } from './conversation-row'
import { useConversationPreviews } from './use-conversation-previews'
import { useConversationTasks } from './use-conversation-tasks'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { mobileHaptic } from '@/lib/mobile-haptics'
import emitter from '@/lib/emitter'

export default function ChatEmpty() {
  const t = useTranslations('record.chat.empty')
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const tasks = useConversationTasks()
  const history = useTranslations('record.chat.history')
  const [openingId, setOpeningId] = useState<number>()

  const {
    conversations,
    currentConversationId,
    loading,
    switchConversation,
    isTemporaryConversation,
  } = useChatStore()

  // 快速 prompt 模板 - 默认模板
  const quickPrompts = useMemo(() => [
    { id: 1, icon: <FileEdit className="w-4 h-4" />, text: t('quickPrompts.writeNote') || '帮我写一篇笔记' },
    { id: 2, icon: <FileText className="w-4 h-4" />, text: t('quickPrompts.summarize') || '帮我总结这段内容' },
    { id: 3, icon: <Lightbulb className="w-4 h-4" />, text: t('quickPrompts.brainstorm') || '帮我头脑风暴一些想法' },
  ], [t])

  const handleQuickPrompt = (prompt: string) => {
    // 将文本插入到输入框
    emitter.emit('quick-prompt-insert', prompt)
  }

  // 与完整列表保持一致，优先显示等你处理的任务和后台新结果。
  const recentConversations = useMemo(() => {
    const priority = { attention: 0, running: 1, unread: 2, recent: 3 }
    const rank = (id: number) => priority[taskGroup(tasks.get(id)) ?? 'recent']
    return conversations
      .filter(c => !c.archivedAt && c.id !== currentConversationId && c.messageCount > 0)
      .sort((a, b) => rank(a.id) - rank(b.id) || b.updatedAt - a.updatedAt)
      .slice(0, 3)
  }, [conversations, currentConversationId, tasks])
  const recentIds = useMemo(() => isTemporaryConversation ? [] : recentConversations.map(item => item.id),
    [isTemporaryConversation, recentConversations])
  const recent = useConversationPreviews({ ids: recentIds })

  async function openRecent(id: number) {
    const state = useChatStore.getState()
    if (openingId !== undefined || state.loading) return
    setOpeningId(id)
    try {
      await switchConversation(id, () => {
        const current = useChatStore.getState()
        return current.currentConversationId === state.currentConversationId
          && current.placeholderSequence === state.placeholderSequence && !current.loading
      }, () => mobileHaptic('selection'))
    } catch {
      toast.error(history('openFailed'))
    } finally {
      setOpeningId(undefined)
    }
  }

  if (isTemporaryConversation) {
    return (
      <Empty className="h-full rounded-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageSquareDashed />
          </EmptyMedia>
          <EmptyTitle>{t('temporary.title')}</EmptyTitle>
          <EmptyDescription>{t('temporary.description')}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="relative flex min-h-full w-full flex-col items-center">
      {/* Dashed background pattern - only visible when empty */}
      <div
        className="absolute inset-0 opacity-[0.03] dark:opacity-[0.05] pointer-events-none"
        style={{
          backgroundImage: `
            linear-gradient(to right, currentColor 1px, transparent 1px),
            linear-gradient(to bottom, currentColor 1px, transparent 1px)
          `,
          backgroundSize: '40px 40px',
          backgroundPosition: 'center center'
        }}
      />

      {/* Gradient fade overlay on edges */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `
            linear-gradient(to right, var(--background) 0%, transparent 15%, transparent 85%, var(--background) 100%),
            linear-gradient(to bottom, var(--background) 0%, transparent 15%, transparent 85%, var(--background) 100%)
          `
        }}
      />

      <div className="relative my-auto w-full max-w-[340px] space-y-5 px-2 py-3">
        {/* Header */}
        <div className="text-center space-y-3">
          <div className="flex items-center justify-center gap-2">
            <MessageCircle className="w-5 h-5 text-primary" />
            <h2 className="text-xl font-semibold tracking-tight">
              {t('title')}
            </h2>
          </div>
          <p className="text-muted-foreground text-sm">
            {t('subtitle')}
          </p>
        </div>

        {/* Quick Prompts */}
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground px-1">{t('quickPrompts.title') || '快速开始'}</p>
          {quickPrompts.map((prompt) => (
            <button
              type="button"
              key={prompt.id}
              onClick={() => handleQuickPrompt(prompt.text)}
              className="group flex h-11 w-full cursor-pointer items-center rounded-lg border bg-primary-foreground px-4 text-left transition-colors hover:border-primary/50"
            >
              <div className="flex items-center justify-between w-full">
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <span className="text-muted-foreground">{prompt.icon}</span>
                  <span className="text-sm font-medium truncate group-hover:text-primary transition-colors">
                    {prompt.text}
                  </span>
                </div>
                <ArrowRight className="w-4 h-4 text-muted-foreground opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100" />
              </div>
            </button>
          ))}
        </div>

        {(recentConversations.length > 0 || conversations.some(item => item.archivedAt && item.messageCount > 0)) && (
          <div className="space-y-0.5">
            <div className="flex items-center justify-between pl-1">
              <p className="text-xs text-muted-foreground">{t(recentConversations.length ? 'recentConversations' : 'conversationHistory')}</p>
              <ConversationHistory variant="all" />
            </div>
            {recentConversations.map(conversation => (
              <ConversationRow
                key={conversation.id}
                compact
                disabled={loading || openingId !== undefined}
                opening={openingId === conversation.id}
                conversation={conversation}
                preview={recent?.previews.get(conversation.id)?.preview}
                task={tasks.get(conversation.id)}
                time={format.relativeTime(conversation.updatedAt, now)}
                onOpen={() => void openRecent(conversation.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
