import type { ParsedMoc } from '@/lib/moc/parse'
export interface ResearchScope { vaultIdentity: string }
export interface ResolvedResearchNote { id: string; path: string; title: string; contentHash: string }
export interface ResearchScopeSnapshot { status: 'invalid' | 'loading' | 'ready'; scope?: ResearchScope; settingsKey: string; epoch: number }
export type ResolveNote = (scope: ResearchScope, noteId: string) => ResolvedResearchNote | null
export interface ResearchWorkspace { id: string; schemaVersion: 1; scope: ResearchScope; mocId: string; revision: number; questions: ResearchQuestion[]; layout: ResearchLayout; selectedMaterials: SelectedMaterial[]; createdAt: number; updatedAt: number }
export interface ResearchQuestion { id: string; parentRef: `m:${string}` | `c:${string}` | `q:${string}`; text: string; origin: 'manual' | 'suggested' }
export type ResearchLayout = Record<string, { x: number; y: number; collapsed: boolean }>
export interface SelectedMaterial { ref: string; kind: 'note' | 'source'; versionHash: string; excerpt?: string }
export interface FrozenResearchInput { runId: string; requestId: string; workspaceId: string; scope: ResearchScope; nodeId: string; inputRevision: number; inputHash: string; mode: 'selected' | 'public-web'; intent: 'research' | 'expand' | 'propose'; question: string; materials: SelectedMaterial[]; frozenText: string }
export type ResearchStatus = 'queued' | 'running' | 'ready' | 'insufficient' | 'unavailable' | 'failed' | 'cancelled' | 'interrupted' | 'stale'
export interface ResearchRun { id: string; revision: number; input: FrozenResearchInput; taskId?: string; status: ResearchStatus; stopReason?: string; answer?: ResearchAnswer; evidenceIds: string[]; createdAt: number; updatedAt: number }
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
export interface PublicationRequest { scope: ResearchScope; runId: string; answerRevision: number; requestedTargets: string[]; requestId: string }
export interface PublicationPlan { steps: unknown[] }
export interface ResearchModelPort { answer(input: FrozenResearchInput, evidence: readonly ResearchEvidence[], signal: AbortSignal): Promise<ResearchAnswer>; expand(input: FrozenResearchInput, signal: AbortSignal): Promise<QuestionSuggestion[]>; propose(input: PublicationRequest, signal: AbortSignal): Promise<PublicationPlan> }
export type QuestionEdit = { type: 'add'; question: ResearchQuestion } | { type: 'rename'; id: string; text: string } | { type: 'move'; id: string; parentRef: ResearchQuestion['parentRef'] } | { type: 'remove'; id: string } | { type: 'set-layout'; id: string; layout: ResearchLayout[string] }
export interface ResearchNode { instanceId: string; refId: string; kind: 'moc' | 'chapter' | 'note' | 'question'; parentRef?: string; title: string; noteId?: string; note?: ResolvedResearchNote; layout?: ResearchLayout[string] }
export interface ResearchEdge { from: string; to: string }
export interface ResearchProblem { reason: 'missing-note' | 'invalid-parent' | 'cycle' | 'invalid-moc'; id: string }
export interface ResearchGraph { nodes: ResearchNode[]; edges: ResearchEdge[]; problems: ResearchProblem[]; moc: ParsedMoc }

export interface ResearchRootInfo { canonicalPath: string; isSymlinkAlias: boolean }
