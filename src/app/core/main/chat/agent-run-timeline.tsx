"use client"

import * as React from "react"
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleMinus,
  Loader2,
  Layers,
  MessageSquare,
  Play,
  ShieldCheck,
  Sparkles,
} from "lucide-react"
import type { AgentChange, AgentRunStatus, AgentSkillSummary, AgentTraceEvent, ToolCall } from "@/lib/agent/types"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Separator } from "@/components/ui/separator"
import { getChatResponseWorkspaceFingerprint } from "@/lib/chat-ui/response-host"
import { AgentContextTray } from "./agent-context-tray"
import type { RagSourceDetail } from "@/types/knowledge"
import {
  agentStatusText,
  formatAgentDuration,
  formatAgentToolActivity,
  formatAgentToolDescription,
  formatAgentToolName,
  getAgentToolIcon,
} from "./agent-display-utils"
import { estimateTokens } from "@/lib/ai/token-counter"
import { getQueuedToolSteps } from "./agent-queued-steps"
import ChatPreview from "./chat-preview"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import emitter from "@/lib/emitter"
import useChatStore from "@/stores/chat"
import type { Chat } from "@/db/chats"
import { Badge } from "@/components/ui/badge"
import { ChatUiMessages } from "@/components/chat-ui/chat-ui-messages"
import { parseChatUiBlocks } from "@/lib/chat-ui/serialization"
import { associateChatUiBlocks } from "@/lib/chat-ui/timeline"
import { AgentApprovalPanel } from "./agent-approval-panel"
import { AgentChangeList } from "./agent-change-list"
import { cancelPendingAgentAction, confirmPendingAgentAction } from "./agent-approval-actions"
import { AgentQuestionPanel, AgentQuestionResult } from "./agent-question-panel"
import { cn } from '@/lib/utils'
import { useChatV3 } from './chat-v3'
import { getAgentArtifactPaths } from "@/lib/agent/artifacts"
import { getReasoningLabel, getReasoningPhase, isReasoningExpanded } from "./reasoning-display"

interface AgentRunTimelineProps {
  chat?: Chat
  modelName?: string
  status?: AgentRunStatus
  isRunning?: boolean
  traceEvents?: AgentTraceEvent[]
  changes?: AgentChange[]
  toolCalls?: ToolCall[]
  ragSources?: string[]
  ragSourceDetails?: RagSourceDetail[]
  loadedSkills?: AgentSkillSummary[]
}

function isFileChange(value: unknown): value is AgentChange {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const change = value as Record<string, unknown>
  return typeof change.id === "string" && typeof change.target === "string"
    && (change.type === "file" || change.type === "editor") && typeof change.reversible === "boolean"
    && (change.before === undefined || typeof change.before === "string")
    && (change.after === undefined || typeof change.after === "string")
}

function eventIcon(event: AgentTraceEvent) {
  if (event.editSkipped || (event.editOutcome && event.editOutcome !== "applied")) {
    return <CircleMinus />
  }
  if (event.status === "error") {
    return <AlertTriangle />
  }

  if (event.status === "running") {
    return <Loader2 className="animate-spin text-ink" />
  }

  if (event.type === "tool_call" || event.type === "tool_result") {
    const Icon = getAgentToolIcon(event.toolName)
    return <Icon />
  }

  if (event.type === 'approval') {
    return <ShieldCheck />
  }

  if (event.type === 'steering') {
    return <MessageSquare />
  }

  if (event.type === "final") {
    return <CheckCircle2 />
  }

  return <Sparkles className="text-ink" />
}

function shouldShowEventMessage(event: AgentTraceEvent) {
  return event.type === "tool_call" ||
    event.type === "tool_result" ||
    event.type === "steering" ||
    event.type === "error"
}

function hasMeaningfulTraceDetail(value: unknown) {
  if (typeof value === "string") {
    return value.trim().length > 0
  }

  if (Array.isArray(value)) {
    return value.length > 0
  }

  if (value && typeof value === "object") {
    return Object.keys(value).length > 0
  }

  return value !== undefined && value !== null
}

function shouldShowTraceEvent(event: AgentTraceEvent) {
  if (event.type === "model_call" || event.type === "model_response") {
    return event.status === "running" || Boolean(event.reasoning?.trim())
      || (event.isIntermediateResponse === false && event.output === undefined)
      || Boolean(
        event.isIntermediateResponse &&
        typeof event.output === "string" &&
        event.output.trim()
      )
  }

  if (event.type === "final") {
    return false
  }

  if (event.type === "change") {
    return false
  }

  if (event.toolName === 'show_result' || event.toolName === 'render_response') return event.status === 'error'

  return true
}

function filterTimelineEvents(events: AgentTraceEvent[]) {
  return events.filter(shouldShowTraceEvent)
}

function getModelResponseContent(event: AgentTraceEvent) {
  if (
    (event.type === "model_call" || event.type === "model_response") &&
    typeof event.output === "string" &&
    event.output.trim()
  ) {
    return event.output
  }

  return undefined
}

function hasRecordedQuestionAnswers(event: AgentTraceEvent) {
  const result = event.output
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false
  const record = result as Record<string, unknown>
  if (record.ok !== true && record.success !== true) return false
  const data = record.data
  return Boolean(data && typeof data === 'object' && !Array.isArray(data)
    && Array.isArray((data as Record<string, unknown>).answers)
    && ((data as Record<string, unknown>).answers as unknown[]).length > 0)
}

function getModelReasoningContent(event: AgentTraceEvent) {
  const reasoning = event.reasoning?.trim()
  if (!reasoning) {
    return undefined
  }

  if (event.status === "running" && reasoning.length > 1200) {
    return `…${reasoning.slice(-1200)}`
  }

  return reasoning
}

function getReceivedTokenCount(event: AgentTraceEvent) {
  if (event.streamedTokenCount !== undefined) {
    return event.streamedTokenCount
  }

  const output = typeof event.output === "string"
    ? event.output
    : event.output
      ? JSON.stringify(event.output)
      : ""
  return estimateTokens(`${event.reasoning || ""}${output}`)
}

function formatTraceDetail(value: unknown) {
  if (typeof value === "string") {
    return value
  }

  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function compactTraceInput(event: AgentTraceEvent) {
  const value = event.input

  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    const visibleInput = { ...value as Record<string, unknown> }
    delete visibleInput.expectedContent
    delete visibleInput.workspaceIdentity
    delete visibleInput.expectedSelection
    if (event.toolName === "attachment_list" || event.toolName === "attachment_read") delete visibleInput.attachmentId
    return hasMeaningfulTraceDetail(visibleInput) ? visibleInput : undefined
  }

  return hasMeaningfulTraceDetail(value) ? value : undefined
}

function compactTraceOutput(event: AgentTraceEvent, visibleMessage?: string) {
  const value = event.output

  if (!hasMeaningfulTraceDetail(value)) {
    return undefined
  }

  if (event.type === "model_call" || event.type === "model_response") {
    return undefined
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return visibleMessage ? undefined : value
  }

  const output = value as {
    ok?: unknown
    success?: unknown
    message?: unknown
    data?: unknown
    error?: unknown
  }

  if (
    "ok" in output ||
    "success" in output ||
    "message" in output ||
    "data" in output ||
    "error" in output
  ) {
    if (event.status !== "error") {
      return visibleMessage ? undefined : output.data
    }

    const compacted: Record<string, unknown> = {}

    if (output.ok !== undefined) compacted.ok = output.ok
    if (output.success !== undefined) compacted.success = output.success
    if (!visibleMessage && output.message !== undefined) compacted.message = output.message
    if (output.error !== undefined) compacted.error = output.error
    if (output.data !== undefined) compacted.data = output.data

    return hasMeaningfulTraceDetail(compacted) ? compacted : undefined
  }

  return visibleMessage ? undefined : value
}

function traceDetailClassName(event: AgentTraceEvent) {
  const maxHeight = event.type === "model_call" || event.type === "model_response"
    ? "max-h-96"
    : "max-h-72"

  return `${maxHeight} overflow-auto rounded bg-muted/60 p-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]`
}

function statusIcon(status: AgentRunStatus, isRunning: boolean) {
  if (isRunning) {
    return <Loader2 className="animate-spin text-ink" />
  }

  if (status === "failed") {
    return <AlertTriangle />
  }

  return <CheckCircle2 />
}

function eventFromToolCall(toolCall: ToolCall): AgentTraceEvent {
  return {
    id: toolCall.id,
    runId: "live",
    type: "tool_call",
    title: toolCall.displayTitle || formatAgentToolName(toolCall.toolName),
    displayTitle: toolCall.displayTitle,
    status: toolCall.status === "running"
      ? "running"
      : toolCall.status === "error"
        ? "error"
        : toolCall.status === "success"
          ? "success"
          : "pending",
    timestamp: toolCall.timestamp,
    toolName: toolCall.toolName,
    input: toolCall.params,
    output: toolCall.result,
    message: toolCall.result?.message || toolCall.result?.error,
  }
}

/** 思考內容；follow 時（思考中）跟著新內容捲到底。 */
function ReasoningText({ text, follow }: { text: string; follow: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (follow && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [text, follow])
  return (
    <div ref={ref}
      className="max-h-48 overflow-y-auto rounded bg-muted/60 p-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-muted-foreground">
      {text}
    </div>
  )
}

export function AgentRunTimeline({
  chat,
  status = "idle",
  isRunning = false,
  traceEvents = [],
  changes = [],
  toolCalls = [],
  ragSources = [],
  ragSourceDetails = [],
  loadedSkills = [],
}: AgentRunTimelineProps) {
  const v3 = useChatV3()
  const t = useTranslations('record.chat')
  const tTask = useTranslations('record.chat.v3.task')
  const taskTitle = useChatStore(state => {
    if (!v3 || chat === undefined) return undefined
    const index = state.chats.findIndex(message => message.id === chat.id)
    for (let i = index - 1; i >= 0; i--) {
      if (state.chats[i].role === 'user') return state.chats[i].content?.trim()
    }
  })
  const workspaceFingerprint = React.useMemo(() => getChatResponseWorkspaceFingerprint(chat?.agentHistory), [chat?.agentHistory])
  const chatLoading = useChatStore(state => state.loading)
  const pendingUiId = useChatStore(state => state.agentState.pendingUiInteraction?.id)
  const pendingApproval = useChatStore(state => state.agentState.pendingConfirmation)
  const pendingQuestion = useChatStore(state => state.agentState.pendingQuestion)
  const activeChatId = useChatStore(state => state.agentState.activeChatId)
  const responsePreview = useChatStore(state => state.agentState.activeChatId === chat?.id
    ? state.agentState.responsePreview : undefined)
  const [expandedEvents, setExpandedEvents] = React.useState<Record<string, boolean>>({})
  const [expandedGroups, setExpandedGroups] = React.useState<Record<string, boolean>>({})
  // Candidate text can still become an intermediate message followed by tools.
  // Collapse only for an actual final reply or a structured final-reply preview.
  const hasFinalResponse = status === 'completed' || traceEvents.some(event => event.type === 'final')
    || Boolean(responsePreview)
  const [processOpen, setProcessOpen] = React.useState(!hasFinalResponse)
  const runId = traceEvents[0]?.runId
  React.useEffect(() => {
    setProcessOpen(!hasFinalResponse)
  }, [hasFinalResponse, runId, chat?.id])
  const [completedText, setCompletedText] = React.useState<Record<string, string>>({})
  const [presentedLive, setPresentedLive] = React.useState(isRunning)
  React.useEffect(() => {
    if (isRunning) setPresentedLive(true)
  }, [isRunning])
  const completeText = React.useCallback((id: string, text: string) => {
    setCompletedText(current => current[id] === text ? current : { ...current, [id]: text })
  }, [])

  const events = React.useMemo(() => {
    if (traceEvents.length > 0) {
      // Fork（almanac ALMNC-75）：V3 執行中把同一輪排隊的工具列成「尚未開始」。
      return filterTimelineEvents(v3 && isRunning
        ? [...traceEvents, ...getQueuedToolSteps(traceEvents, toolCalls)]
        : traceEvents)
    }

    return toolCalls.map(eventFromToolCall)
  }, [traceEvents, toolCalls, v3, isRunning])
  const fileChanges = React.useMemo(() => {
    const byId = new Map<string, AgentChange>()
    const add = (value: unknown) => {
      if (isFileChange(value)) byId.set(value.id, { ...byId.get(value.id), ...value })
    }
    traceEvents.filter(event => event.type === "change").forEach(event => add(event.output))
    toolCalls.forEach(call => {
      if (Array.isArray(call.result?.changes)) call.result.changes.forEach(add)
    })
    if (Array.isArray(changes)) changes.forEach(add)
    return [...byId.values()]
  }, [changes, traceEvents, toolCalls])
  const liveApproval = isRunning && chat?.id === activeChatId ? pendingApproval : undefined
  const reviewEvents = React.useMemo(() => {
    const byProposal = new Map<string, AgentTraceEvent>()
    const recordedChangeIds = new Set(fileChanges.map(change => change.id))
    const hasRecordedChange = (event: AgentTraceEvent) => {
      if (!event.output || typeof event.output !== "object" || Array.isArray(event.output)) return false
      const outputChanges = (event.output as { changes?: unknown }).changes
      return Array.isArray(outputChanges) && outputChanges.some(change => isFileChange(change) && recordedChangeIds.has(change.id))
    }
    for (const event of traceEvents) {
      const preview = event.approvalPreview
      if (!preview || preview.originalContent === undefined || preview.modifiedContent === undefined) continue
      if (liveApproval && (liveApproval.traceEventId === event.id
        || (!liveApproval.traceEventId && event.type === "approval" && event.status === "running" && liveApproval.toolName === event.toolName))) continue
      if (event.type !== "approval" && !event.editSkipped && !event.editOutcome && !hasRecordedChange(event)) continue
      const key = JSON.stringify([
        event.runId, event.toolName, preview.filePath, preview.operation,
        preview.version, preview.from, preview.to, preview.originalContent, preview.modifiedContent,
      ])
      // Fold the execution result into its approval before deciding whether the
      // file card replaces it. Selection previews contain fragments, not files.
      byProposal.set(key, event)
    }
    return [...byProposal.values()].filter(event => {
      const applied = event.editOutcome === "applied" || (!event.editOutcome && !event.editSkipped
        && event.type !== "approval" && event.status === "success")
      if (applied && hasRecordedChange(event)) return false
      const preview = event.approvalPreview
      return !(event.type === "approval" && event.approvalDecision === "approved" && !event.editOutcome
        && preview?.from === undefined && preview?.to === undefined
        && fileChanges.some(change => change.target === preview?.filePath && change.after === preview?.modifiedContent))
    })
  }, [traceEvents, liveApproval, fileChanges])
  const detachedReviewIds = React.useMemo(() => new Set(reviewEvents.map(event => event.id)), [reviewEvents])

  const allUiBlocks = React.useMemo(() => parseChatUiBlocks(chat?.uiBlocks), [chat?.uiBlocks])
  const uiBlocks = React.useMemo(() => allUiBlocks.filter(block => block.placement === undefined || block.placement === 'step'), [allUiBlocks])
  const hasUnreadableUi = Boolean(chat?.uiBlocks && chat.uiBlocks.trim() !== '[]' && allUiBlocks.length === 0)
  const uiByEvent = React.useMemo(() => associateChatUiBlocks(events, uiBlocks), [events, uiBlocks])
  const unmatchedUi = React.useMemo(() => {
    const matched = new Set([...uiByEvent.values()].flat().map(block => block.id))
    return uiBlocks.filter(block => !matched.has(block.id))
  }, [uiBlocks, uiByEvent])
  const hasRunningEvent = events.some((event) => event.status === "running")
  const sequencePresentation = !hasFinalResponse && (isRunning || presentedLive)
  const visibleEvents = React.useMemo(() => {
    if (!sequencePresentation) return events
    const visible: AgentTraceEvent[] = []
    for (const event of events) {
      visible.push(event)
      const text = getModelResponseContent(event)
      // Keep later items queued while this paragraph is still streaming or
      // visibly typing. Tool execution itself is independent of presentation.
      if (text && (event.status === 'running' || completedText[event.id] !== text)) break
    }
    return visible
  }, [events, completedText, sequencePresentation])
  const segments = React.useMemo(() => {
    const result: { id: string; kind: 'event' | 'tools'; events: AgentTraceEvent[] }[] = []
    for (const event of visibleEvents) {
      // Active items stay at the top level; only completed tool calls are grouped.
      const standalone = Boolean(getModelResponseContent(event))
        || (isRunning && (event.status === 'running' || event.status === 'pending'))
        || event.type === 'approval' || event.type === 'steering' || event.type === 'error'
        || event.toolName === 'show_ui' || event.toolName === 'ask_user_question'
      const previous = result.at(-1)
      if (!standalone && previous?.kind === 'tools') {
        previous.events.push(event)
      } else {
        result.push({ id: event.id, kind: standalone ? 'event' : 'tools', events: [event] })
      }
    }
    return result
  }, [visibleEvents, isRunning])
  const artifacts = React.useMemo(() => getAgentArtifactPaths(chat?.agentHistory, toolCalls), [chat?.agentHistory, toolCalls])
  const [liveNow, setLiveNow] = React.useState(() => Date.now())
  const [presentationStartedAt] = React.useState(() => chat?.createdAt ?? Date.now())

  React.useEffect(() => {
    if (!isRunning && !hasRunningEvent) {
      return
    }

    setLiveNow(Date.now())
    const timer = window.setInterval(() => {
      setLiveNow(Date.now())
    }, 100)

    return () => window.clearInterval(timer)
  }, [hasRunningEvent, isRunning])

  const toggleEvent = (id: string, expanded: boolean) => {
    setExpandedEvents(current => ({ ...current, [id]: !expanded }))
  }

  if (!isRunning && traceEvents.length === 0 && events.length === 0 && fileChanges.length === 0 && ragSources.length === 0 && loadedSkills.length === 0 && uiBlocks.length === 0) {
    return hasUnreadableUi && chat ? <ChatUiMessages chat={chat} /> : null
  }

  const lastEvent = events.at(-1)
  const streamingText = Boolean(lastEvent && getModelResponseContent(lastEvent)
    && lastEvent.status === 'running')
  const showStatusRow = (isRunning && (events.length === 0 || streamingText))
    || (events.length === 0 && (traceEvents.length > 0 || status === 'failed' || status === 'stopped'))
  const durationEvents = traceEvents.length > 0 ? traceEvents : events
  const processStartedAt = Math.min(presentationStartedAt, ...durationEvents.map(event => event.timestamp))
  const processFinishedAt = durationEvents.length > 0
    ? Math.max(...durationEvents.map((event) => event.timestamp + (event.duration || 0)))
    : undefined
  const processDuration = Math.max(0, (isRunning ? liveNow : processFinishedAt ?? processStartedAt) - processStartedAt)
  const processLabel = t(isRunning ? 'input.agent.timeline.processing' : 'input.agent.timeline.elapsed', {
    duration: Math.floor(processDuration / 1000),
  })

  const renderEvent = (event: AgentTraceEvent) => {
    const eventUi = uiByEvent.get(event.id) ?? []
    const hasUi = eventUi.length > 0
    const waitingForUi = eventUi.some(block => block.id === pendingUiId && block.status === 'pending')
    const isApproval = event.type === 'approval'
    const reviewOutsideProcess = detachedReviewIds.has(event.id) || Boolean(liveApproval && isApproval
      && (liveApproval.traceEventId === event.id || (!liveApproval.traceEventId && event.status === 'running' && liveApproval.toolName === event.toolName)))
    const isQuestion = event.toolName === 'ask_user_question'
    const ownsRun = Boolean(isRunning && chat && chat.id === activeChatId)
    const activeApproval = isApproval && ownsRun && pendingApproval
      && (pendingApproval.traceEventId ? pendingApproval.traceEventId === event.id : event.status === 'running' && pendingApproval.toolName === event.toolName)
      ? pendingApproval : undefined
    const activeQuestion = isQuestion && ownsRun && pendingQuestion
      && (pendingQuestion.traceEventId === event.id || pendingQuestion.toolCallId === event.id || (!pendingQuestion.traceEventId && !pendingQuestion.toolCallId && event.status === 'running'))
      ? pendingQuestion : undefined
    const hasHostUi = isApproval || isQuestion
    const approvalConfirmed = event.approvalDecision === 'approved' || (event.status === 'success' && event.message === '用户已确认操作。')
    const approvalStatus = activeApproval ? 'input.agent.confirmation.title'
      : approvalConfirmed ? 'input.agent.confirmation.confirmed'
        : event.approvalDecision === 'denied' || event.approvalDecision === 'steered' || event.status === 'error'
          ? 'input.agent.confirmation.cancelled' : 'input.agent.ui.expired'
    const storedExpanded = expandedEvents[event.id] ?? (event.editSkipped || eventUi.some(block => block.mode === 'display'))
    const isModelEvent = event.type === "model_call" || event.type === "model_response"
    // V3：有思考內容的模型事件，思考中展開、結束自動收起並顯示「思考了 N 秒」。
    const reasoningPhase = v3 && isModelEvent ? getReasoningPhase(event, isRunning) : null
    const reasoningLabel = reasoningPhase ? getReasoningLabel(reasoningPhase, event.reasoningDuration) : null
    const eventLabel = reasoningLabel ? tTask(reasoningLabel.key, reasoningLabel.key === 'thoughtFor' ? { seconds: reasoningLabel.seconds } : undefined)
      : event.editOutcome && event.editOutcome !== "applied" ? t(`input.agent.changes.${event.editOutcome}`)
      : event.editSkipped ? t("input.agent.editorEditSkipped") : hasUi ? eventUi[0].title : event.toolName
      ? (v3 ? formatAgentToolDescription(event, count => tTask('targets', { count })) : formatAgentToolActivity(event))
      : event.title
    const visibleMessage = !hasUi && !hasHostUi && shouldShowEventMessage(event) ? event.message : undefined
    const modelResponseContent = getModelResponseContent(event)
    const modelReasoningContent = getModelReasoningContent(event)
    const inputDetail = hasUi || hasHostUi || event.editSkipped ? undefined : compactTraceInput(event)
    const outputDetail = hasUi || hasHostUi || modelResponseContent || event.editOutcome ? undefined : compactTraceOutput(event, visibleMessage)
    const hasTraceDetails = Boolean(
      visibleMessage || inputDetail !== undefined || outputDetail !== undefined
    )
    const hasDetails = Boolean(
      hasUi ||
      (hasHostUi && !reviewOutsideProcess) ||
      modelReasoningContent ||
      hasTraceDetails
    )
    const stepWaiting = Boolean(waitingForUi || activeApproval || (activeQuestion && activeQuestion.response === undefined))
    const forceExpanded = waitingForUi || Boolean((activeApproval && !reviewOutsideProcess && !v3) || (!v3 && activeQuestion)) || (isModelEvent && event.status === "running" && !reasoningPhase)
    const expanded = forceExpanded || (reasoningPhase ? isReasoningExpanded(expandedEvents[event.id], reasoningPhase) : storedExpanded)
    const canToggle = hasDetails && !forceExpanded
    const displayDuration = event.duration ?? (
      event.status === "running"
        ? Math.max(0, liveNow - event.timestamp)
        : undefined
    )
    const receivedTokenCount = isModelEvent ? getReceivedTokenCount(event) : 0
    const toolIsRunning = isRunning && event.status === 'running' && !hasHostUi && !hasUi
      && (event.type === 'tool_call' || event.type === 'tool_result')
    return (
      <div key={event.id} role="listitem" className="min-w-0 text-sm">
        {(!modelResponseContent || modelReasoningContent) && <Marker asChild>
          <button
            type="button"
            className="group min-h-6 py-0.5 transition-colors hover:text-foreground"
            onClick={() => canToggle && toggleEvent(event.id, expanded)}
            aria-expanded={hasDetails ? expanded : undefined}
          >
            <MarkerIcon>{v3 ? (
              <span className={cn("grid size-3.5 place-items-center rounded-sm border border-faint",
                event.status === "success" && !stepWaiting && "border-invert bg-invert text-invert-ink")}
                role="img" aria-label={tTask(stepWaiting ? 'waiting' : event.status === 'success' ? 'completed'
                  : event.status === 'error' ? 'failed' : event.status === 'pending' ? 'pending' : 'runningStep')}>
                {stepWaiting ? null : event.status === "success" ? <Check className="size-2.5!" />
                  : event.status === "error" ? <AlertTriangle className="size-2.5!" />
                    : event.status === "running" && <Loader2 className="size-2.5! animate-spin" />}
              </span>
            ) : eventIcon(event)}</MarkerIcon>
            <MarkerContent className="flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="agent-tool-title min-w-0 flex-1 truncate" data-running={!v3 && toolIsRunning} title={eventLabel}>
                {eventLabel}
              </span>
              {hasUi && <Badge variant="secondary">{t(`input.agent.ui.${eventUi[0].status === 'pending' ? waitingForUi ? 'waiting' : 'expired' : eventUi[0].status}`)}</Badge>}
              {v3 && stepWaiting && <span className="shrink-0 text-xs text-faint">{tTask('waiting')}</span>}
              {isApproval && (!v3 || !stepWaiting) && <Badge variant="secondary">{event.editOutcome ? t(`input.agent.changes.${event.editOutcome}`) : t(approvalStatus)}</Badge>}
              {isQuestion && (!v3 || !stepWaiting) && <Badge variant="secondary">{t(`input.agent.ui.${activeQuestion ? 'waiting' : hasRecordedQuestionAnswers(event) ? 'submitted' : event.status === 'error' ? 'cancelled' : 'expired'}`)}</Badge>}
              {displayDuration !== undefined && !reasoningPhase && (
                <span className={cn("shrink-0 text-xs tabular-nums text-muted-foreground", v3 && "font-mono text-ui-numeric text-faint")}>
                  {formatAgentDuration(displayDuration)}
                </span>
              )}
              {receivedTokenCount > 0 && (
                <span className={cn("shrink-0 text-xs tabular-nums text-muted-foreground", v3 && "font-mono text-ui-numeric text-faint")}>
                  · {v3 ? tTask('tokens', { count: receivedTokenCount }) : `${receivedTokenCount.toLocaleString()} tokens`}
                </span>
              )}
            </span>
            </MarkerContent>
            {canToggle && (
              <MarkerIcon>
                {expanded ? <ChevronDown /> : <ChevronRight />}
              </MarkerIcon>
            )}
          </button>
        </Marker>}

        {expanded && isApproval && event.toolName && !reviewOutsideProcess && !(v3 && activeApproval) && (
          <div className="mt-2 min-w-0 pb-2">
            <AgentApprovalPanel
              pendingConfirmation={activeApproval ?? { toolName: event.toolName, params: event.input ?? {}, ...event.approvalPreview }}
              readOnly={!activeApproval}
              showProposedDiff={!activeApproval && approvalStatus === 'input.agent.confirmation.cancelled'}
              outcome={event.editOutcome}
              embedded
              onConfirm={(scope, acceptedHunks) => confirmPendingAgentAction(scope, activeApproval?.id, acceptedHunks)}
              onCancel={() => cancelPendingAgentAction(activeApproval?.id)}
            />
          </div>
        )}

        {expanded && isQuestion && (!v3 || !activeQuestion) && (
          <div className="mt-2 min-w-0 pb-2">
            {activeQuestion
              ? <AgentQuestionPanel chatId={chat?.id} traceEventId={event.id} embedded />
              : <AgentQuestionResult event={event} />}
          </div>
        )}

        {expanded && hasUi && chat && (
          <div className="mt-2 min-w-0 pb-2">
            <ChatUiMessages chat={chat} blocks={eventUi} embedded />
          </div>
        )}

        {modelReasoningContent && expanded && (event.status !== "running" || reasoningPhase) && (
          <div className="mt-2 min-w-0 pb-2 text-xs">
            <ReasoningText text={modelReasoningContent} follow={reasoningPhase === "thinking"} />
          </div>
        )}

        {modelResponseContent && (
          <div className="min-w-0">
            <ChatPreview
              text={modelResponseContent}
              streaming={isRunning && event.status === "running"}
              artifacts={artifacts}
              onDisplayComplete={text => completeText(event.id, text)}
              containerClassName="max-w-full md:max-w-full"
            />
          </div>
        )}

        {expanded && hasTraceDetails && (
          <div className="mt-2 flex min-w-0 flex-col gap-2 pb-2 text-xs">
            {visibleMessage && (
              <div className="flex flex-col gap-1">
                <div className="font-medium text-muted-foreground">{t('input.agent.resultSummary')}</div>
                <div className="rounded bg-muted/60 p-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-muted-foreground">
                  {visibleMessage}
                </div>
              </div>
            )}
            {inputDetail !== undefined && (
              <div className="flex flex-col gap-1">
                <div className="font-medium text-muted-foreground">{t('input.agent.queryParameters')}</div>
                <pre className={traceDetailClassName(event)}>{formatTraceDetail(inputDetail)}</pre>
              </div>
            )}
            {outputDetail !== undefined && (
              <div className="flex flex-col gap-1">
                <div className="font-medium text-muted-foreground">{t('input.agent.toolResult')}</div>
                <pre className={traceDetailClassName(event)}>{formatTraceDetail(outputDetail)}</pre>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  const processContent = (
    <div className="flex flex-col gap-2">
      <AgentContextTray
        workspaceFingerprint={workspaceFingerprint ?? (status === 'completed' || chat?.agentHistory ? null : undefined)}
        ragSources={ragSources}
        ragSourceDetails={ragSourceDetails}
        loadedSkills={loadedSkills}
      />

      {events.length > 0 && (
        <div role="list" className={cn("flex min-w-0 flex-col gap-2", v3 && "gap-0.5")}>
          {v3 ? visibleEvents.map(renderEvent) : segments.map(segment => {
            if (segment.kind === 'event' || segment.events.length === 1) return renderEvent(segment.events[0])
            const running = isRunning && segment.events.some(event => event.status === 'running' || event.status === 'pending')
            const failed = segment.events.some(event => event.status === 'error' && !event.editOutcome && !event.editSkipped)
            const tools = segment.events.filter(event => event.toolName)
            const firstIcon = getAgentToolIcon(tools[0]?.toolName)
            const GroupIcon = tools.length > 0 && tools.every(event => getAgentToolIcon(event.toolName) === firstIcon)
              ? firstIcon : Layers
            const label = [...new Set(tools.map(event => event.displayTitle || event.title || formatAgentToolName(event.toolName || '')))].join(' · ')
              || t('input.agent.thinking')
            return (
              <Collapsible key={segment.id} role="listitem" className="min-w-0"
                open={expandedGroups[segment.id] ?? false}
                onOpenChange={open => setExpandedGroups(current => ({ ...current, [segment.id]: open }))}>
                <CollapsibleTrigger asChild>
                  <Marker asChild>
                    <button type="button" className="group min-h-6 py-0.5 transition-colors hover:text-foreground" aria-busy={running}>
                      <MarkerIcon>{running ? <Loader2 className="animate-spin" /> : failed ? <AlertTriangle /> : <GroupIcon />}</MarkerIcon>
                      <MarkerContent className="flex-1 truncate">{label}</MarkerContent>
                      {tools.length > 1 && <span className="shrink-0 text-xs text-muted-foreground">{t('input.agent.timeline.tools', { count: tools.length })}</span>}
                      <MarkerIcon><ChevronRight className="transition-transform group-data-[state=open]:rotate-90" /></MarkerIcon>
                    </button>
                  </Marker>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div role="list" className="mt-1 flex min-w-0 flex-col gap-1">
                    {segment.events.map(renderEvent)}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )
          })}
        </div>
      )}

      {chat && unmatchedUi.length > 0 && <ChatUiMessages chat={chat} blocks={unmatchedUi} />}

      {showStatusRow && !v3 && (
        <Marker role="status" className="py-1.5">
          <MarkerIcon>{statusIcon(status, isRunning)}</MarkerIcon>
          <MarkerContent>{agentStatusText[status]}</MarkerContent>
        </Marker>
      )}

    </div>
  )

  const completedSteps = events.filter(event => event.status === 'success' || event.status === 'error').length
  const waiting = status === 'waiting_approval' || status === 'waiting_answer'
    || Boolean(liveApproval || (isRunning && chat?.id === activeChatId && pendingQuestion && pendingQuestion.response === undefined))
  const progress = status === 'completed' ? 100 : events.length === 0 ? 0 : 100 * completedSteps / events.length
  const taskStatus = waiting ? tTask('waiting')
    : !isRunning && (status === 'completed' || status === 'failed' || status === 'stopped') ? tTask(status)
      : tTask('running', { current: completedSteps, total: events.length })

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Collapsible className={cn("flex min-w-0 flex-col gap-2", v3 && "rounded-[10px] border border-line bg-bg px-2.5 py-2")}
        open={processOpen || (v3 && events.length === 0)} onOpenChange={setProcessOpen}>
        {v3 && <>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <h3 className="truncate text-ui-compact font-semibold text-ink" title={taskTitle}>{taskTitle || tTask('title')}</h3>
            <span className="shrink-0 text-xs text-faint" role="status">{taskStatus}</span>
          </div>
          <div role="progressbar" aria-label={tTask('progress')} aria-valuenow={Math.round(progress)}
            className="h-[3px] overflow-hidden rounded-full bg-line-soft">
            <div className="h-full bg-ink transition-[width] motion-reduce:transition-none" style={{ width: `${progress}%` }} />
          </div>
        </>}
        {/* Fork（almanac ALMNC-75）：沒有任何步驟時不顯示「看 0 個步驟」這個空清單。 */}
        {v3 ? events.length > 0 && <CollapsibleTrigger asChild>
          <button type="button" className="flex w-fit items-center gap-1 rounded text-xs text-muted-ink hover:text-ink">
            {processOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            {tTask(processOpen ? 'hideSteps' : 'showSteps', { count: events.length })}
          </button>
        </CollapsibleTrigger> : <CollapsibleTrigger asChild>
          <Marker asChild>
            <button type="button" className="group min-h-6 py-0.5 transition-colors hover:text-foreground">
              <MarkerContent className="truncate">{processLabel || agentStatusText[status]}</MarkerContent>
              <MarkerIcon><ChevronRight className="transition-transform group-data-[state=open]:rotate-90" /></MarkerIcon>
            </button>
          </Marker>
        </CollapsibleTrigger>}
        {!v3 && <Separator />}
        <CollapsibleContent>
          {processContent}
          {hasUnreadableUi && chat && <ChatUiMessages chat={chat} />}
        </CollapsibleContent>
      </Collapsible>
      {liveApproval && !v3 && <AgentApprovalPanel
        key={liveApproval.id ?? liveApproval.traceEventId ?? liveApproval.toolName}
        pendingConfirmation={liveApproval}
        onConfirm={(scope, acceptedHunks) => confirmPendingAgentAction(scope, liveApproval.id, acceptedHunks)}
        onCancel={() => cancelPendingAgentAction(liveApproval.id)}
      />}
      {reviewEvents.map(event => (
        <AgentApprovalPanel
          key={event.id}
          pendingConfirmation={{ toolName: event.toolName ?? "", params: event.input ?? {}, ...event.approvalPreview }}
          readOnly
          embedded
          outcome={event.editOutcome ?? (event.editSkipped ? "not-applied"
            : event.approvalDecision === "denied" || event.approvalDecision === "steered" ? "cancelled" : undefined)}
        />
      ))}
      <AgentChangeList changes={fileChanges} chatId={chat?.id} isRunning={isRunning} />
      {!isRunning && status === "stopped" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5"
          disabled={chatLoading}
          onClick={() => emitter.emit(
            'quick-prompt-send',
            t('input.agent.resume.prompt')
          )}
        >
          <Play className="size-3.5" />
          {t('input.agent.resume.action')}
        </Button>
      )}
    </div>
  )
}
