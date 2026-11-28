import type OpenAI from 'openai'
import type { AiConfig } from '@/app/core/setting/config'
import type { RuntimeChatAttachment } from '@/lib/chat-attachments'
import type { AgentImageAttachment } from '@/lib/chat-image-context'
import type { ChatResponsePreview, PendingChatUi, RequestChatUi } from '@/lib/chat-ui/types'
import type { KnowledgeWikiPageCandidate, KnowledgeOriginalGrant, RagSourceDetail } from '@/types/knowledge'

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[]
export interface JsonObject {
  [key: string]: JsonValue
}

export interface JsonSchema {
  $schema?: string
  $ref?: string
  $defs?: Record<string, JsonSchema>
  type?: string | string[]
  description?: string
  enum?: JsonPrimitive[]
  const?: JsonPrimitive
  oneOf?: JsonSchema[]
  anyOf?: JsonSchema[]
  allOf?: JsonSchema[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  additionalProperties?: boolean | JsonSchema
  default?: JsonValue
  [key: string]: unknown
}

export interface AgentMcpToolMetadata {
  serverId: string
  serverName: string
  toolName: string
  annotations?: {
    title?: string
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  trustToolAnnotations: boolean
  deferred?: boolean
}

export type AgentToolCategory =
  | 'editor'
  | 'note'
  | 'folder'
  | 'tag'
  | 'mark'
  | 'chat'
  | 'memory'
  | 'skill'
  | 'mcp'
  | 'system'
  | 'attachment'
  | 'image'
  | 'canvas'
  | 'web'

export type AgentToolRisk =
  | 'read'
  | 'editor-write'
  | 'file-create'
  | 'file-update'
  | 'memory-write'
  | 'delete'
  | 'script'
  | 'skill-install'
  | 'external'
  | 'medium'

export type AgentPermissionMode = 'read-only' | 'ask' | 'auto-edit'

export interface AgentContextSnapshot {
  activeChatId?: number
  activeFilePath?: string
  activeCanvasId?: string
  currentEditorState?: AgentEditorStateSnapshot
  userInput: string
  currentQuote?: AgentQuoteSnapshot
  availableSkills?: AgentSkillSummary[]
  selectedSkills?: string[]
  selectedMcpServerIds?: string[]
  attachments?: RuntimeChatAttachment[]
  imageAttachments?: AgentImageAttachment[]
}

export interface AgentEditorStateSnapshot {
  markdown: string
  wordCount: number
  charCount: number
  totalLines: number
  numberedLines: string
  version: number
  selection?: AgentEditorSelectionSnapshot
}

export interface AgentEditorSelectionSnapshot {
  text: string
  from: number
  to: number
  startLine: number
  endLine: number
}

export interface AgentQuoteSnapshot {
  fileName: string
  articlePath?: string
  startLine: number
  endLine: number
  from: number
  to: number
  fullContent?: string
  selectionToken?: string
}

export interface AgentSkillSummary {
  id: string
  name: string
  description?: string
  scope?: 'global' | 'project'
}

export interface AgentToolExecutionContext {
  requestUserQuestion?: (questions: AgentUserQuestion[], signal?: AbortSignal) => Promise<AgentUserAnswer[] | null>
  requestUserInteraction?: RequestChatUi
  signal?: AbortSignal
  runId: string
  workspaceIdentity?: string
  context: AgentContextSnapshot
}

export interface AgentChange {
  id: string
  type: 'editor' | 'file' | 'tag' | 'mark' | 'memory' | 'chat' | 'folder' | 'canvas'
  target: string
  before?: string
  after?: string
  reversible: boolean
  summary?: string
  /** Workspace identity captured before the write; never infer it from the current UI. */
  workspacePath?: string
  revertedAt?: number
  outcome?: 'applied' | 'unverified'
}

export interface AgentEditPreview {
  parseInlineMarkdown?: boolean
  kind?: 'editor' | 'file'
  operation?: 'create' | 'update' | 'delete'
  version?: number
  baseContent?: string
  previewParams?: Record<string, unknown>
  originalContent?: string
  modifiedContent?: string
  filePath?: string
  from?: number
  to?: number
}

export interface AgentToolResult {
  ok: boolean
  message: string
  data?: unknown
  error?: string
  changes?: AgentChange[]
  /** Private evidence grants; the model receives only lightweight page previews. */
  wikiPages?: KnowledgeWikiPageCandidate[]
  sourceGrants?: Record<string, KnowledgeOriginalGrant>
}

export interface AgentTool {
  name: string
  title: string
  description: string
  category: AgentToolCategory
  risk: AgentToolRisk
  inputSchema: JsonSchema
  execute: (
    input: Record<string, unknown>,
    context: AgentToolExecutionContext
  ) => Promise<AgentToolResult>
  legacyName?: string
  mcp?: AgentMcpToolMetadata
}

export type AgentRunStatus =
  | 'idle'
  | 'analyzing_images'
  | 'preparing_context'
  | 'thinking'
  | 'calling_tool'
  | 'waiting_approval'
  | 'waiting_answer'
  | 'applying_change'
  | 'recovering'
  | 'steering'
  | 'completed'
  | 'stopped'
  | 'failed'

export interface AgentTraceEvent {
  editSkipped?: boolean
  editOutcome?: 'applied' | 'not-applied' | 'cancelled' | 'stale' | 'unverified'
  approvalDecision?: AgentApprovalDecision
  approvalPreview?: AgentEditPreview
  id: string
  runId: string
  type:
    | 'model_call'
    | 'model_response'
    | 'tool_call'
    | 'tool_result'
    | 'approval'
    | 'steering'
    | 'change'
    | 'error'
    | 'final'
  title: string
  status: 'pending' | 'running' | 'success' | 'error'
  timestamp: number
  duration?: number
  toolName?: string
  displayTitle?: string
  input?: Record<string, unknown>
  output?: unknown
  message?: string
  reasoning?: string
  /** 從送出請求到思考結束（開始輸出回覆或呼叫工具）的毫秒數；只有模型有輸出思考時才有值 */
  reasoningDuration?: number
  isIntermediateResponse?: boolean
  streamedTokenCount?: number
  streamedCharacterCount?: number
}

export interface AgentApprovalRequest extends AgentEditPreview {
  id: string
  runId: string
  toolName: string
  title: string
  risk: AgentToolRisk
  params: Record<string, unknown>
  previewParams?: Record<string, unknown>
  originalContent?: string
  modifiedContent?: string
  filePath?: string
  from?: number
  to?: number
  canApproveForSession?: boolean
  sessionApprovalType?: 'runtime-script'
  sessionApprovalKey?: string
}

export interface AgentRuntimeInput {
  userInput: string
  aiConfig?: AiConfig
  messages?: OpenAI.Chat.ChatCompletionMessageParam[]
  imageUrls?: string[]
  activeChatId?: number
  activeFilePath?: string
  activeEditorOnly?: boolean
  activeCanvasId?: string
  currentEditorState?: AgentEditorStateSnapshot
  currentQuote?: AgentQuoteSnapshot
  availableSkills?: AgentSkillSummary[]
  selectedSkills?: string[]
  selectedMcpServerIds?: string[]
  attachments?: RuntimeChatAttachment[]
  imageAttachments?: AgentImageAttachment[]
  permissionMode?: AgentPermissionMode
  conversationId?: number
  workspaceId?: string
  useMemories?: boolean
  /** Fork（#30）：背景任務用來替換可用工具（唯讀＋草稿版檔案操作）。 */
  transformTools?: (tools: AgentTool[]) => AgentTool[]
  /** Return a refusal before the runtime parses arguments, previews, or executes a tool call. */
  authorizeToolCall?: (toolName: string, offered: boolean) => Promise<AgentToolResult | undefined>
  /** Fork（almanac ALMNC-54.7）：角色的工作指示與記憶（右側欄的指揮官），附在系統提示詞裡；不取代自訂系統提示詞。 */
  rolePrompt?: string
  /** #57：「用這個提示詞開新對話」設定的系統提示詞，取代（不是附加於）全域的自訂系統提示詞設定。 */
  systemPromptOverride?: string
}

export interface AgentSteeringPayload {
  sequence: number
  text: string
  selectedSkills?: string[]
  imageUrls?: string[]
  additionalContext?: string
  currentQuote?: AgentQuoteSnapshot
  attachments?: RuntimeChatAttachment[]
  imageAttachments?: AgentImageAttachment[]
}

export type AgentApprovalDecision = 'approved' | 'denied' | 'steered'

/**
 * Fork（almanac ALMNC-76）：使用者只接受了部分改動。acceptedHunks 是被接受的處（0 起算），
 * 切段與核准面板相同（hunk-review 的 buildDiffHunks）。全部接受仍回 'approved'，全部拒絕回 'denied'。
 */
export interface AgentPartialApproval {
  decision: 'partial'
  acceptedHunks: number[]
}

export type AgentApprovalResponse = AgentApprovalDecision | AgentPartialApproval

export interface AgentUserQuestion {
  question: string
  options: Array<{ label: string; description?: string }>
  multiSelect: boolean
}

export interface AgentUserAnswer {
  question: string
  selected: string[]
}

export interface AgentRuntimeCallbacks {
  requestUserQuestion?: AgentToolExecutionContext['requestUserQuestion']
  requestUserInteraction?: RequestChatUi
  onStatus?: (status: AgentRunStatus) => void
  onSteeringDelivered?: (payloads: AgentSteeringPayload[]) => void
  onTrace?: (event: AgentTraceEvent) => void
  onToolCall?: (toolCall: ToolCall) => void
  onChange?: (change: AgentChange) => void
  onStep?: (step: AgentStep) => void
  onCandidateAnswerRender?: (markdownContent: string) => void
  onCandidateAnswerClear?: () => void
  onResponsePreview?: (preview: ChatResponsePreview | undefined, runId: string) => void
  onFinalAnswerRender?: (markdownContent: string) => void
  requestConfirmation?: (
    toolName: string,
    params: Record<string, unknown>,
    context?: {
      previewParams?: Record<string, unknown>
      originalContent?: string
      modifiedContent?: string
      filePath?: string
      from?: number
      to?: number
    }
  ) => Promise<AgentApprovalResponse>
}

export interface AgentRuntimeResult {
  runId: string
  content: string
  stopped: boolean
  steps: AgentStep[]
  toolCalls: ToolCall[]
  changes: AgentChange[]
  trace: AgentTraceEvent[]
}

// Compatibility types kept for existing store/UI while the runtime is rewritten.
export type ToolParameterType = 'string' | 'number' | 'boolean' | 'array' | 'object'

export interface ToolParameter {
  name: string
  type: ToolParameterType
  description: string
  required: boolean
  default?: any
}

export interface Tool {
  name: string
  description: string
  parameters: ToolParameter[]
  requiresConfirmation: boolean
  category: 'note' | 'chat' | 'tag' | 'mark' | 'search' | 'mcp' | 'system' | 'editor'
  execute: (params: Record<string, any>) => Promise<ToolResult>
}

export interface ToolResult {
  success: boolean
  data?: any
  error?: string
  message?: string
  changes?: AgentChange[]
}

export interface ToolCall {
  id: string
  toolName: string
  displayTitle?: string
  params: Record<string, any>
  result?: ToolResult
  status: 'pending' | 'running' | 'success' | 'error'
  timestamp: number
}

export interface ConfirmationRecord {
  id?: string
  runId?: string
  chatId?: number
  conversationId?: number
  traceEventId?: string
  workspacePath?: string
  toolName: string
  params: Record<string, any>
  status: 'pending' | 'confirmed' | 'cancelled' | 'superseded'
  timestamp: number
  scope?: 'once' | 'conversation'
  sessionApprovalType?: 'runtime-script'
  sessionApprovalKey?: string
  /** Fork（almanac ALMNC-76）：部分接受時被接受的處（0 起算）；沒有代表整份接受。 */
  acceptedHunks?: number[]
}

export interface AgentState {
  responsePreview?: ChatResponsePreview
  pendingUiInteraction?: PendingChatUi
  pendingQuestion?: {
    id: string
    chatId?: number
    runId?: string
    traceEventId?: string
    toolCallId?: string
    workspacePath?: string
    conversationId?: number
    questions: AgentUserQuestion[]
    response?: AgentUserAnswer[] | null
  }
  activeChatId?: number
  activeModelId?: string
  activeModelName?: string
  runId?: string
  status?: AgentRunStatus
  isRunning: boolean
  isThinking: boolean
  currentThought: string
  thoughtHistory: string[]
  completedSteps: AgentStep[]
  currentAction?: string
  currentObservation?: string
  toolCalls: ToolCall[]
  traceEvents?: AgentTraceEvent[]
  changes?: AgentChange[]
  maxIterations: number
  currentIteration: number
  pendingConfirmation?: AgentEditPreview & {
    id?: string
    runId?: string
    chatId?: number
    conversationId?: number
    traceEventId?: string
    workspacePath?: string
    toolName: string
    params: Record<string, any>
    previewParams?: Record<string, any>
    originalContent?: string
    modifiedContent?: string
    filePath?: string
    from?: number
    to?: number
    canApproveForSession?: boolean
    sessionApprovalType?: 'runtime-script'
    sessionApprovalKey?: string
  }
  confirmationHistory: ConfirmationRecord[]
  loadedSkills?: AgentSkillSummary[]
  selectedSkills?: string[]
  currentStepStartTime?: number
  ragSources?: string[]
  ragSourceDetails?: RagSourceDetail[]
  isFinalAnswerMode?: boolean
  finalAnswerContent?: string
}

export interface AgentStep {
  thought: string
  action?: {
    tool: string
    params: Record<string, any>
  }
  observation?: string
  duration?: number
}

export type ReActStep = AgentStep
