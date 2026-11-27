import type { Proposal } from '@/lib/collect/types'
import type { ParsedMoc } from '@/lib/moc/parse'
export interface ResearchScope { vaultIdentity: string }
export interface ResolvedResearchNote { id: string; path: string; title: string; contentHash: string }
export interface ResearchScopeSnapshot { status: 'invalid' | 'loading' | 'ready'; scope?: ResearchScope; settingsKey: string; epoch: number }
export type ResolveNote = (scope: ResearchScope, noteId: string) => ResolvedResearchNote | null
export interface ResearchWorkspace { id: string; schemaVersion: 1; scope: ResearchScope; mocId: string; revision: number; questions: ResearchQuestion[]; layout: ResearchLayout; selectedMaterials: SelectedMaterial[]; createdAt: number; updatedAt: number }
export interface ResearchQuestion { id: string; parentRef: `m:${string}` | `c:${string}` | `q:${string}`; text: string; origin: 'manual' | 'suggested' }
/** x／y 只有使用者拖曳定位時才寫（ALMNC-96.4）；只因折疊寫下的紀錄沒有座標，位置照自動排。 */
export type ResearchLayout = Record<string, { x?: number; y?: number; collapsed: boolean }>
export interface SelectedMaterial { ref: string; kind: 'note' | 'source'; versionHash: string; excerpt?: string }
export interface FrozenResearchInput { runId: string; requestId: string; workspaceId: string; scope: ResearchScope; nodeId: string; inputRevision: number; inputHash: string; selectionHash?: string; mode: 'selected' | 'public-web'; intent: 'research' | 'expand' | 'propose'; question: string; materials: SelectedMaterial[]; frozenText: string }
export type ResearchStatus = 'queued' | 'running' | 'ready' | 'insufficient' | 'unavailable' | 'failed' | 'cancelled' | 'interrupted' | 'stale'
export interface ResearchRun { id: string; revision: number; input: FrozenResearchInput; taskId?: string; status: ResearchStatus; stopReason?: string; answer?: ResearchAnswer; evidenceIds: string[]; createdAt: number; updatedAt: number }
/** 一個沒拿到內容的來源（P07）。有搜尋摘要時它仍可能有一則 metadata_only 證據。 */
export interface ResearchSourceFailure { url: string; stage: 'url' | 'capture'; code: string }
/** 實際用到的供應者（P07）：回答模型在有結果時記下，搜尋供應者在收集完成時記下。不代表費用或請求次數。 */
export interface ResearchRunProvenance { answerModel?: ResearchModelInfo; searchProvider?: string }
/** 在上面的 ResearchRun 之外多兩個可選欄位，原欄位形狀不變。 */
export interface ResearchRun { sourceFailures?: ResearchSourceFailure[]; provenance?: ResearchRunProvenance }
/**
 * 不合格的模型回覆原文（P07），只供本機診斷：另一張表，不是研究結果，不進備份。
 * id：研究是 runId，子題建議是那次扣次數的 requestId。
 */
export interface ResearchDiagnostic { id: string; kind: 'answer' | 'expand' | 'proposal'; code: string; raw: string; model?: ResearchModelInfo; createdAt: number }
export interface ResearchEvidence { id: string; runId: string; sourceId?: string; noteId?: string; versionHash: string; url?: string; title: string; quote: string; checkedAt: number; check: 'selected_note' | 'page_match' | 'metadata_only' | 'unverified' }
export interface ResearchAnswer { summary: string; claims: Array<{ text: string; stance: 'supports' | 'contradicts' | 'uncertain'; evidenceIds: string[] }>; gaps: string[]; sufficiency: 'sufficient' | 'insufficient' }
export interface ResearchPolicy { maxSearchRequests: 1; maxNewSources: 3; maxQuestionSuggestions: 5; timeoutMs: 120000; automaticRetries: 0; manualDailyLimit: 10 }
export interface ResearchBudgetRequest { requestId: string; operation: 'research' | 'expand' | 'propose' | 'revise' }
export interface BudgetReservation { requestId: string; scope: ResearchScope; day: string; operation: ResearchBudgetRequest['operation']; reservedAt: number }
export interface ResearchStepRef { publicationId: string; stepId: string; expectedRevision: number }
export type ResearchStepStatus = 'pending' | 'applying' | 'applied' | 'partial' | 'conflict' | 'rejected' | 'interrupted' | 'superseded' | 'undone' | 'removed'
export type ResearchDecisionAction = 'reject' | 'restore' | 'remove'
export interface ResearchProposalRef { version: 1; scope: ResearchScope; publicationId: string; stepId: string; publicationRevision: number; evidenceIds: string[]; dependsOnStepId?: string }
export interface QuestionSuggestion { text: string; parentRef: ResearchQuestion['parentRef'] }
/** 畫面上顯示、以及結果上記下的模型身分（P07）。不含端點或金鑰。 */
export interface ResearchModelInfo { provider: string; model: string }
/** 扣次數之前與呼叫模型之前的模型檢查（P07）；token 數是估計值。 */
export interface ResearchInputSize { model: ResearchModelInfo; estimatedTokens: number; budgetTokens: number }
export type ResearchModelCheck =
  | ({ ok: true } & ResearchInputSize)
  | ({ ok: false; reason: 'input-too-large' } & ResearchInputSize)
  | { ok: false; reason: 'model-unavailable' }
export interface PublicationRequest { scope: ResearchScope; runId: string; answerRevision: number; requestedTargets: string[]; requestId: string }
// ── P08（ALMNC-96.8）：指揮官的提案。 ──
/** 既有章節收錄的意圖。首次只提交筆記步驟；收錄步驟由 P09 在接受筆記成功後依這個生成。 */
export interface ResearchChapterIntent { chapterId: string; relation: string }
/** 指揮官能提的只有新增筆記與在既有筆記後面補充；沒有任何欄位能表達刪除、搬移、合併、新領域或行程。 */
export type ResearchPlanStep =
  | { type: 'note.create'; title: string; body: string; evidenceIds: string[]; chapter?: ResearchChapterIntent }
  | { type: 'note.edit'; noteId: string; append: string; evidenceIds: string[]; chapter?: ResearchChapterIntent }
export interface PublicationPlan { steps: ResearchPlanStep[] }
/** 一則引用的來源。check 是引文比對等級，任何一級都不代表主張成立。 */
export interface ResearchProposalSource { evidenceId: string; title: string; url?: string; noteId?: string; check: ResearchEvidence['check'] }
export interface ResearchChapterTarget extends ResearchChapterIntent { mocId: string; mocTitle: string; chapterTitle: string }
/**
 * 一個步驟的審核內容。journal 步驟存一份不可編輯的快照；收集卡由它組出來（proposal-adapter.toResearchProposal）。
 * itemRevision 是收集卡 id 裡的版本：再次討論的新版本比舊版本大。
 */
export interface ResearchStepReview {
  version: 1
  itemRevision: number
  title: string
  /** note.create 是整份內文；note.edit 只有要補上的段落。 */
  body: string
  noteId?: string
  notePath?: string
  mocPath?: string
  chapter?: ResearchChapterTarget
  evidenceIds: string[]
  sources: ResearchProposalSource[]
  question: string
  sufficiency: ResearchAnswer['sufficiency']
  commander: { agentId: string; name: string }
  researcher?: { agentId: string; name: string }
  answerModel?: ResearchModelInfo
  searchProvider?: string
  /** 產生這個版本的那次發起（扣次數用的 requestId）。 */
  requestId: string
  conversationId?: number
  /** 再次討論：這個版本取代哪一張卡。 */
  supersedes?: { publicationId: string; stepId: string; proposalKey: string }
}
/** 收集卡上的審核內容：步驟的快照加上接受前後的完整內容（before＝null 是新增）。 */
export interface ResearchProposalReview extends ResearchStepReview { action: ResearchStepType; before: string | null; after: string }
/** P08：指揮官提案時看得到的東西。全部由呼叫端讀好、驗過；模型接點只負責組成文字、呼叫、解析。 */
export interface ResearchProposalContext {
  /** 資料段落邊界用的一次性字串。 */
  nonce: string
  /** 指揮官的工作指示（含個別記憶）。 */
  instructions: string
  question: string
  answer: ResearchAnswer
  evidence: ResearchEvidence[]
  /** 可以補充的筆記（研究看過、版本沒變）。 */
  notes: Array<{ noteId: string; title: string; content: string }>
  /** 可以收錄的現有章節。 */
  chapters: Array<{ chapterId: string; title: string }>
  /** 有值＝再次討論：只改 previous 這一步的內容。 */
  revision?: { note: string; history: ReadonlyArray<{ role: string; content: string }>; previous: ResearchPlanStep }
}
/** P08：再次討論。只能改待審步驟的文字；種類、目標、章節與證據沿用。conversationId 是這次討論回到的對話。 */
export interface ResearchRevisionRequest {
  original: Proposal
  note: string
  history: ReadonlyArray<{ role: string; content: string }>
  requestId: string
  scope: ResearchScope
  conversationId?: number
}
export interface ResearchModelPort {
  answer(input: FrozenResearchInput, evidence: readonly ResearchEvidence[], signal: AbortSignal): Promise<ResearchAnswer>
  expand(input: FrozenResearchInput, signal: AbortSignal): Promise<QuestionSuggestion[]>
  /** P08 在 P01 的簽章後面多一個 context：模型接點不自己讀研究庫或筆記。 */
  propose(input: PublicationRequest, signal: AbortSignal, context: ResearchProposalContext): Promise<PublicationPlan>
}
export type QuestionEdit = { type: 'add'; question: ResearchQuestion } | { type: 'rename'; id: string; text: string } | { type: 'move'; id: string; parentRef: ResearchQuestion['parentRef'] } | { type: 'remove'; id: string } | { type: 'set-layout'; id: string; layout: ResearchLayout[string] }
export interface ResearchNode { instanceId: string; refId: string; kind: 'moc' | 'chapter' | 'note' | 'question'; parentRef?: string; title: string; noteId?: string; note?: ResolvedResearchNote; layout?: ResearchLayout[string] }
export interface ResearchEdge { from: string; to: string }
export interface ResearchProblem { reason: 'missing-note' | 'invalid-parent' | 'cycle' | 'invalid-moc'; id: string }
export interface ResearchGraph { nodes: ResearchNode[]; edges: ResearchEdge[]; problems: ResearchProblem[]; moc: ParsedMoc }

export interface ResearchRootInfo { canonicalPath: string; isSymlinkAlias: boolean }

// ── P02（ALMNC-96.2）：出版 journal。P08／P09 沿用，不另造副本。 ──
export type ResearchStepType = 'note.create' | 'note.edit' | 'moc.entry.add'
export type ResearchOutboxState = 'pending' | 'submitted' | 'withdrawn'
export interface ResearchSubmitReceipt { collectItemId: string; proposalId: string; submittedAt: number }
/** remove 之後留下的墓碑：outbox 不得再補卡。 */
export interface ResearchTombstone { removedAt: number }
export interface ResearchPublicationStep {
  id: string; type: ResearchStepType; targetRef: string; status: ResearchStepStatus
  beforeHash: string | null; afterHash: string | null; before: string | null; after: string | null
  opIds: string[]; dependsOn: string[]
  /** P09: fixed before the first file write; survives a restart. */
  preparedNoteId?: string; preparedPath?: string; batchId?: string
  /** 卡片審核時的快照；實際準備寫入的 before／after 和它不同時才有（收錄會依目前的 MOC 重算）。 */
  reviewedBefore?: string | null; reviewedAfter?: string
  metadataPending?: boolean; indexed?: boolean; sourcesLinked?: boolean
  membershipPending?: boolean
  /** P08：指揮官提案的審核內容。note 步驟一定有。 */
  review?: ResearchStepReview
  outboxState: ResearchOutboxState
  /** 穩定的收集項目／提案 id；可寫的 journal 一定有，匯入的歷史一定沒有。 */
  collectItemId?: string; proposalId?: string
  submitReceipt?: ResearchSubmitReceipt
  tombstone?: ResearchTombstone
  /** R2：維修標記，和決策 status 分開；隔離壞資料只改這兩欄。 */
  repairState?: 'needs_repair'; repairReason?: string
  /** 只在匯入的歷史上：來源當時的狀態。 */
  importedStatus?: ResearchStepStatus
}
/** 有這個欄位的 publication 是匯入的唯讀歷史。 */
export interface ResearchImportedHistory { sourcePublicationId: string; sourceVaultIdentity: string; importedAt: number }
export interface ResearchPublication {
  id: string; scope: ResearchScope; runId: string; revision: number
  authorRole: 'commander'; authorAgentId: string
  steps: ResearchPublicationStep[]; sourceIds: string[]; supersededBy?: string; createdAt: number
  historical?: ResearchImportedHistory
}

// ── P02（ALMNC-96.2）：可攜備份與匯入。 ──
export interface ResearchNoteVersion { id: string; contentHash: string | null }
/** 匯出當時來源庫的 MOC 與引用筆記版本；contentHash 一律用 lib/ops/version 的 contentVersion。 */
export interface ResearchBaseline { moc: ResearchNoteVersion; notes: ResearchNoteVersion[] }
export interface ResearchVersionMismatch { id: string; expected: string | null; actual: string | null }
export interface ResearchWorkspaceConflict { reason: 'version-mismatch' | 'version-unreadable'; mismatches: ResearchVersionMismatch[]; detectedAt: number }
/**
 * runIds：匯入進來、只讀的歷史 run；之後在這份工作稿上新開的 run 不在裡面。
 * verifiedAt（P06）：匯入後第一次讀得到目標庫的啟動，基準版本比對通過的時間。有值就不再比對。
 * 只是這一庫的本機紀錄，不在備份格式裡。
 */
export interface ResearchImportOrigin { sourceWorkspaceId: string; sourceVaultIdentity: string; importedAt: number; runIds: string[]; baseline: ResearchBaseline; verifiedAt?: number }
/** 在上面的 ResearchWorkspace 之外多兩個可選欄位，原欄位形狀不變。 */
export interface ResearchWorkspace {
  /** 有值就是凍結：不能改工作稿、不能新開 run 或出版。 */
  conflict?: ResearchWorkspaceConflict
  importOrigin?: ResearchImportOrigin
}
export interface ResearchBundle {
  format: 'almanac-research'; version: 1
  workspace: ResearchWorkspace; runs: ResearchRun[]; evidence: ResearchEvidence[]; publications: ResearchPublication[]
  baseline: ResearchBaseline
}
