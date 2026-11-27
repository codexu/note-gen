// Fork（almanac ALMNC-96.8／P08）：指揮官把一份完成的研究整理成待審提案。依賴全部注入；預設接線在 proposal-runtime.ts。
// 只有使用者按「交給指揮官」（或在工作台再次討論）才會走到這裡。順序：零網路檢查 → 扣一次當日次數 → 問指揮官一次
// → 嚴格解析 → journal 與研究對象在同一個交易寫下 → 持久送出收集卡。這裡不寫任何筆記。
import { proposalNoteContent } from '@/lib/collect/builders'
import type { Proposal } from '@/lib/collect/types'
import { contentVersion } from '@/lib/ops/version'
import { reserveResearchBudget } from './budget'
import { researchContinuationBlock, type ResearchContinuationBlock } from './coordinator'
import { ResearchError, type ResearchErrorCode } from './errors'
import { ResearchModelError } from './model-adapter'
import {
  abandonResearchStep, submitResearchCollectStep, supersedeResearchStep, withOutboxLock, type ResearchOutboxDeps,
} from './outbox'
import {
  readResearchProposal, researchContentHash, researchItemId, researchProposalId, researchProposalKey, toResearchProposal,
} from './proposal-adapter'
import type { ResearchRepository } from './repository'
import { ResearchOutputError, validatePublicationPlan, type PublicationTargets } from './result-schema'
import { untilAborted } from './task-runner'
import type {
  PublicationPlan, PublicationRequest, ResearchBudgetRequest, ResearchChapterTarget, ResearchEvidence, ResearchModelCheck,
  ResearchModelInfo, ResearchModelPort, ResearchPlanStep, ResearchPolicy, ResearchProposalContext, ResearchProposalRef,
  ResearchPublication, ResearchPublicationStep, ResearchRevisionRequest, ResearchRun, ResearchScope, SelectedMaterial,
} from './types'
import { without } from './without'

export interface ProposalNote { noteId: string; title: string; path: string; content: string; versionHash: string }

export interface ProposalDeps extends ResearchOutboxDeps {
  ready(): Promise<void>
  policy: ResearchPolicy
  newId(): string
  /** 啟用中的指揮官；沒有就不能提案。只有指揮官能當出版的作者。 */
  commander(): Promise<{ agentId: string; name: string; instructions: string } | null>
  researcher(): Promise<{ agentId: string; name: string } | null>
  /** 工作稿所屬 MOC 目前的章節（有 C 編號、沒長成新 MOC 的）。 */
  chapters(scope: ResearchScope, mocId: string): Promise<{ mocTitle: string; chapters: Array<{ chapterId: string; title: string }> } | null>
  materialsCurrent(scope: ResearchScope, materials: readonly SelectedMaterial[]): Promise<boolean>
  /** 可補充筆記目前的完整內容；讀不到的不回。versionHash 和研究材料同一種算法。 */
  readNotes(scope: ResearchScope, noteIds: readonly string[]): Promise<ProposalNote[]>
  checkModel(context: ResearchProposalContext): Promise<ResearchModelCheck>
  propose: ResearchModelPort['propose']
}

export type ResearchProposalRefusal =
  | ResearchContinuationBlock
  | 'commander-disabled' | 'answer-changed' | 'already-proposed' | 'invalid-targets' | 'moc-unavailable' | 'materials-changed'
  | 'model-unavailable' | 'input-too-large' | 'budget-exhausted' | 'duplicate-request' | 'frozen'
  | 'cancelled' | 'timeout' | 'model-error' | 'invalid-output' | 'submit-failed' | 'start-failed'
  | 'stale-card' | 'needs-repair' | 'decided' | 'readonly' | 'membership-no-revise'

export class ResearchProposalRefusedError extends Error {
  constructor(readonly reason: ResearchProposalRefusal, cause?: unknown) {
    super(`RESEARCH_PROPOSAL_REFUSED: ${reason}`, { cause })
    this.name = 'ResearchProposalRefusedError'
  }
}

const refuse = (reason: ResearchProposalRefusal): never => {
  throw new ResearchProposalRefusedError(reason)
}

const REFUSAL_BY_CODE: Partial<Record<ResearchErrorCode, ResearchProposalRefusal>> = {
  STALE_INPUT: 'stale-input', RUN_CLOSED: 'not-finished', WORKSPACE_FROZEN: 'frozen', NOT_FOUND: 'not-found',
  BUDGET_EXHAUSTED: 'budget-exhausted', READONLY_HISTORY: 'readonly',
}

type CancelReason = 'cancelled' | 'scope-changed' | 'feature-disabled'
type Stop = (reason: CancelReason | 'timeout') => void

/** 進行中的提案，給生命週期監看取消。 */
const active = new Set<Stop>()

/** 換庫、切回舊介面、關掉實驗開關：立刻中止，晚到的回覆不寫入。 */
export function cancelResearchProposals(reason: Exclude<CancelReason, 'cancelled'>): void {
  for (const stop of active) stop(reason)
}

interface Session {
  signal: AbortSignal
  stopped(): CancelReason | 'timeout' | undefined
  /** 模型回覆拿到了：期限只管到這裡。 */
  replied(): void
}

async function withSession<T>(signal: AbortSignal, timeoutMs: number, work: (session: Session) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let stopped: CancelReason | 'timeout' | undefined
  const stop: Stop = reason => {
    stopped ??= reason
    controller.abort()
  }
  const onAbort = () => stop('cancelled')
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  active.add(stop)
  const timer = setTimeout(() => stop('timeout'), timeoutMs)
  try {
    return await work({ signal: controller.signal, stopped: () => stopped, replied: () => clearTimeout(timer) })
  } catch (error) {
    if (stopped) throw new ResearchProposalRefusedError(stopped, error)
    if (error instanceof ResearchProposalRefusedError) throw error
    const reason = error instanceof ResearchError ? REFUSAL_BY_CODE[error.code] : undefined
    throw new ResearchProposalRefusedError(reason ?? 'start-failed', error)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    active.delete(stop)
  }
}

/** 每次要對外呼叫或寫入之前問一次：沒被取消、研究仍是完成且沒過期、同一庫、功能開著、指揮官啟用中。 */
async function blocked(scope: ResearchScope, runId: string, deps: ProposalDeps, session: Session): Promise<ResearchProposalRefusal | null> {
  if (session.stopped()) return session.stopped()!
  const block = await researchContinuationBlock(scope, runId, deps)
  if (block) return block
  if (!await deps.commander()) return 'commander-disabled'
  return session.stopped() ?? null
}

async function assertOpen(scope: ResearchScope, runId: string, deps: ProposalDeps, session: Session): Promise<void> {
  const reason = await blocked(scope, runId, deps, session)
  if (reason) refuse(reason)
}

interface Prepared {
  run: ResearchRun
  mocId: string
  mocTitle: string
  chapters: Array<{ chapterId: string; title: string }>
  notes: ProposalNote[]
  evidence: ResearchEvidence[]
  commander: { agentId: string; name: string; instructions: string }
}

/** 零網路、不扣次的部分：研究、MOC 章節、可補充筆記的目前內容、證據。 */
async function prepare(
  scope: ResearchScope, runId: string, noteIds: readonly string[], deps: ProposalDeps, session: Session,
): Promise<Prepared> {
  await assertOpen(scope, runId, deps, session)
  const run = (await deps.repository.getRun(scope, runId))!
  if (!run.answer) refuse('not-finished')
  const commander = await deps.commander() ?? refuse('commander-disabled')
  const workspace = await deps.repository.getWorkspace(scope, run.input.workspaceId) ?? refuse('not-found')
  const moc = await deps.chapters(scope, workspace.mocId) ?? refuse('moc-unavailable')
  if (!await deps.materialsCurrent(scope, run.input.materials)) refuse('materials-changed')
  const notes = noteIds.length ? await deps.readNotes(scope, noteIds) : []
  const version = new Map(run.input.materials.map(material => [material.ref, material.versionHash]))
  if (noteIds.some(noteId => notes.find(note => note.noteId === noteId)?.versionHash !== version.get(`n:${noteId}`))) {
    refuse('materials-changed')
  }
  const evidence = await deps.repository.listEvidence(scope, runId)
  return { run, mocId: workspace.mocId, mocTitle: moc.mocTitle, chapters: moc.chapters, notes, evidence, commander }
}

function contextOf(
  prepared: Prepared, chapters: Prepared['chapters'], nonce: string, revision?: ResearchProposalContext['revision'],
): ResearchProposalContext {
  return {
    nonce, instructions: prepared.commander.instructions, question: prepared.run.input.question, answer: prepared.run.answer!,
    evidence: prepared.evidence, notes: prepared.notes.map(({ noteId, title, content }) => ({ noteId, title, content })), chapters,
    ...(revision ? { revision } : {}),
  }
}

const targetsOf = (context: ResearchProposalContext): PublicationTargets => ({
  evidenceIds: new Set(context.evidence.map(item => item.id)),
  noteIds: new Set(context.notes.map(note => note.noteId)),
  chapterIds: new Set(context.chapters.map(chapter => chapter.chapterId)),
})

/** 模型檢查 → 扣一次次數 → 問指揮官一次 → 嚴格驗證。回覆不合格就整份丟掉，不重試、不修補。 */
async function askCommander(
  request: PublicationRequest, operation: ResearchBudgetRequest['operation'], context: ResearchProposalContext,
  deps: ProposalDeps, session: Session,
): Promise<PublicationPlan> {
  const check = await deps.checkModel(context)
  if (!check.ok) refuse(check.reason)
  const model: ResearchModelInfo | undefined = check.ok ? check.model : undefined
  // 帳本對重送的 requestId 會回原本的預留、看不出是重送：用過的就不能再發起一次。
  if (await deps.repository.hasReservation(request.scope, request.requestId)) refuse('duplicate-request')
  await assertOpen(request.scope, request.runId, deps, session)
  await reserveResearchBudget(request.scope, { requestId: request.requestId, operation }, deps.policy, deps)
  await assertOpen(request.scope, request.runId, deps, session)
  try {
    const plan = await untilAborted(() => deps.propose(structuredClone(request), session.signal, structuredClone(context)), session.signal)
    session.replied()
    return validatePublicationPlan(plan, targetsOf(context))
  } catch (error) {
    if (session.stopped()) refuse(session.stopped()!)
    if (error instanceof ResearchModelError) {
      refuse(error.code === 'INPUT_TOO_LARGE' ? 'input-too-large' : 'model-unavailable')
    }
    if (error instanceof ResearchOutputError) {
      await deps.repository.saveDiagnostic(request.scope, {
        id: request.requestId, kind: 'proposal', code: error.code, raw: error.raw, ...(model ? { model } : {}), createdAt: deps.now(),
      }).catch(caught => console.error('[research-map] could not keep the raw model output:', caught))
      refuse('invalid-output')
    }
    throw new ResearchProposalRefusedError('model-error', error)
  }
}

type ReviewExtras = Pick<NonNullable<ResearchPublicationStep['review']>, 'itemRevision' | 'requestId' | 'conversationId' | 'supersedes'>

async function journalStep(
  publicationId: string, stepId: string, planned: ResearchPlanStep, prepared: Prepared, deps: ProposalDeps, extras: ReviewExtras,
): Promise<ResearchPublicationStep> {
  const note = planned.type === 'note.edit' ? prepared.notes.find(item => item.noteId === planned.noteId)! : undefined
  const title = planned.type === 'note.create' ? planned.title : note!.title
  const body = planned.type === 'note.create' ? planned.body : planned.append
  const before = note ? note.content : null
  // 補充：原文一個字不動，只在後面接上新段落。
  const after = note ? `${note.content.trimEnd()}\n\n${body}\n` : proposalNoteContent({
    id: stepId, kind: 'note', title, body, due: '', time: '', tags: [],
  })
  let chapter: ResearchChapterTarget | undefined
  if (planned.chapter) {
    const found = prepared.chapters.find(item => item.chapterId === planned.chapter!.chapterId)!
    chapter = { ...planned.chapter, mocId: prepared.mocId, mocTitle: prepared.mocTitle, chapterTitle: found.title }
  }
  const evidenceIds = [...new Set(planned.evidenceIds)]
  const sources = evidenceIds.map(id => {
    const item = prepared.evidence.find(entry => entry.id === id)!
    return {
      evidenceId: id, title: item.title, check: item.check,
      ...(item.url ? { url: item.url } : {}), ...(item.noteId ? { noteId: item.noteId } : {}),
    }
  })
  const researcher = await deps.researcher()
  const { provenance } = prepared.run
  const itemId = researchItemId(publicationId, stepId, extras.itemRevision)
  return {
    id: stepId, type: planned.type, targetRef: note ? `n:${note.noteId}` : `new:${title}`, status: 'pending',
    beforeHash: contentVersion(before), afterHash: contentVersion(after), before, after, opIds: [], dependsOn: [],
    review: {
      version: 1, title, body,
      ...(note ? { noteId: note.noteId, notePath: note.path } : {}),
      ...(chapter ? { chapter } : {}),
      evidenceIds, sources, question: prepared.run.input.question, sufficiency: prepared.run.answer!.sufficiency,
      commander: { agentId: prepared.commander.agentId, name: prepared.commander.name },
      ...(researcher ? { researcher } : {}),
      ...(provenance?.answerModel ? { answerModel: provenance.answerModel } : {}),
      ...(provenance?.searchProvider ? { searchProvider: provenance.searchProvider } : {}),
      ...extras,
    },
    outboxState: 'pending', collectItemId: itemId, proposalId: researchProposalId(itemId),
  }
}

/**
 * journal（和研究對象在同一個交易）先寫下，再一步一步持久送出收集卡。中途任何一步沒成功，還沒送出的步驟全部撤回，
 * 不留給之後的對帳補送（那會讓取消失效）。呼叫端拿著 outbox 鎖。
 */
async function commitAndSubmit(publication: ResearchPublication, deps: ProposalDeps, session: Session): Promise<ResearchPublication> {
  const { scope, runId } = publication
  await assertOpen(scope, runId, deps, session)
  await deps.repository.commitPublication(scope, publication)
  let reason: ResearchProposalRefusal | null = null
  const stillAllowed = async () => (reason = await blocked(scope, runId, deps, session)) === null
  for (const [index, step] of publication.steps.entries()) {
    try {
      await submitResearchCollectStep(scope, publication.id, step.id, deps, stillAllowed)
    } catch (error) {
      for (const rest of publication.steps.slice(index + 1)) await abandonResearchStep(scope, publication.id, rest.id, deps)
      throw new ResearchProposalRefusedError(session.stopped() ?? reason ?? 'submit-failed', error)
    }
  }
  return (await deps.repository.getPublication(scope, publication.id))!
}

/** 已經有一份還算數的提案（等決定或已寫入）。撤回、放棄、取代、復原、待維修的不算。 */
const LIVE_STATUSES = new Set<ResearchPublicationStep['status']>(['pending', 'applying', 'applied', 'partial', 'conflict', 'interrupted'])
export const hasLiveProposal = (publications: readonly ResearchPublication[]): boolean =>
  publications.some(publication => !publication.historical && publication.steps.some(step =>
    LIVE_STATUSES.has(step.status) && step.outboxState !== 'withdrawn' && !step.tombstone && !step.repairState))

const drafting = new Set<string>()

/** 「交給指揮官」。requestedTargets：n:<筆記>（研究的材料）與 c:<章節>（工作稿所屬 MOC 的現有章節）。 */
export async function draftResearchPublication(
  input: PublicationRequest, deps: ProposalDeps, signal: AbortSignal,
): Promise<ResearchPublication> {
  const request = structuredClone(input)
  const { scope, runId } = request
  const key = JSON.stringify([scope.vaultIdentity, runId])
  if (drafting.has(key)) refuse('already-proposed')
  drafting.add(key)
  try {
    return await withSession(signal, deps.policy.timeoutMs, async session => {
      await deps.ready()
      await assertOpen(scope, runId, deps, session)
      const run = (await deps.repository.getRun(scope, runId))!
      if (run.revision !== request.answerRevision) refuse('answer-changed')
      if (hasLiveProposal(await deps.repository.listPublications(scope, runId))) refuse('already-proposed')

      const targets = [...new Set(request.requestedTargets)]
      const noteIds = targets.filter(target => target.startsWith('n:')).map(target => target.slice(2))
      const chapterIds = targets.filter(target => target.startsWith('c:')).map(target => target.slice(2))
      const materials = new Set(run.input.materials.filter(material => material.kind === 'note').map(material => material.ref))
      if (noteIds.length + chapterIds.length !== targets.length || noteIds.some(id => !materials.has(`n:${id}`))) refuse('invalid-targets')

      const prepared = await prepare(scope, runId, noteIds, deps, session)
      const chapters = prepared.chapters.filter(chapter => chapterIds.includes(chapter.chapterId))
      if (chapters.length !== chapterIds.length) refuse('invalid-targets')

      const plan = await askCommander(request, 'propose', contextOf(prepared, chapters, request.requestId), deps, session)
      const publicationId = deps.newId()
      const steps: ResearchPublicationStep[] = []
      for (const [index, planned] of plan.steps.entries()) {
        steps.push(await journalStep(publicationId, `s${index + 1}`, planned, prepared, deps, {
          itemRevision: 0, requestId: request.requestId,
        }))
      }
      return withOutboxLock(scope, () => commitAndSubmit({
        id: publicationId, scope: { ...scope }, runId, revision: 0, authorRole: 'commander',
        // 只帶引用到的證據本來就有的 S；沒有 S 的證據靠 journal 的研究出處連回去，不替它造 S。
        authorAgentId: prepared.commander.agentId, steps, createdAt: deps.now(),
        sourceIds: [...new Set(prepared.evidence.filter(item => steps.some(step => step.review!.evidenceIds.includes(item.id)))
          .flatMap(item => item.sourceId ? [item.sourceId] : []))],
      }, deps, session))
    })
  } finally {
    drafting.delete(key)
  }
}

export interface ResearchActionTarget { ref: ResearchProposalRef; publication: ResearchPublication; step: ResearchPublicationStep }

/**
 * 每個動作之前比對 journal（同步投影不讀研究庫，這裡才讀）：同一庫、步驟還在等決定、已送出、沒有待維修，
 * 卡片內容和 journal 快照一致。呼叫端寫入時以回傳的 publication.revision 做 CAS。
 */
export async function checkResearchStepForAction(
  scope: ResearchScope, proposal: Proposal, repository: ResearchRepository,
): Promise<ResearchActionTarget> {
  const ref = readResearchProposal(proposal) ?? refuse('stale-card')
  if (ref.scope.vaultIdentity !== scope.vaultIdentity) refuse('scope-changed')
  const publication = await repository.getPublication(scope, ref.publicationId) ?? refuse('stale-card')
  if (publication.historical) refuse('readonly')
  const step = publication.steps.find(item => item.id === ref.stepId)
  if (!step || step.proposalId !== proposal.id || publication.revision < ref.publicationRevision) return refuse('stale-card')
  if (step.tombstone || step.status !== 'pending') refuse('decided')
  if (step.repairState) refuse('needs-repair')
  if (step.outboxState !== 'submitted'
    || researchContentHash(toResearchProposal(publication, step.id)) !== researchContentHash(proposal)) refuse('stale-card')
  return { ref, publication, step }
}

const sameSet = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && [...left].sort().every((value, index) => value === [...right].sort()[index])

/** 待審步驟改回「指揮官的步驟」的樣子：再次討論只能改它的文字。 */
function planStepOf(step: ResearchPublicationStep): ResearchPlanStep {
  const review = step.review!
  const chapter = review.chapter ? { chapter: { chapterId: review.chapter.chapterId, relation: review.chapter.relation } } : {}
  return step.type === 'note.create'
    ? { type: 'note.create', title: review.title, body: review.body, evidenceIds: [...review.evidenceIds], ...chapter }
    : { type: 'note.edit', noteId: review.noteId!, append: review.body, evidenceIds: [...review.evidenceIds], ...chapter }
}

/** 種類、目標、章節與證據一個都不能變，而且文字要真的不一樣。 */
function revisedStep(plan: PublicationPlan, previous: ResearchPlanStep): ResearchPlanStep {
  const [next] = plan.steps
  const kept = plan.steps.length === 1 && next.type === previous.type
    && (next.type !== 'note.edit' || next.noteId === (previous as typeof next).noteId)
    && sameSet(next.evidenceIds, previous.evidenceIds)
    && next.chapter?.chapterId === previous.chapter?.chapterId && next.chapter?.relation === previous.chapter?.relation
  if (!kept || JSON.stringify(next) === JSON.stringify(previous)) refuse('invalid-output')
  return next
}

/**
 * 再次討論一張研究卡。新版本是一份新的出版（同一個步驟 id、版本加一、自己的收集項目），持久送出之後才把舊步驟標成
 * 被取代並拿掉舊卡。任何一步失敗，舊版本照舊等決定，失敗的新版撤回。只能修訂還在等決定的步驟。
 */
export async function reviseResearchProposal(
  input: ResearchRevisionRequest, deps: ProposalDeps, signal: AbortSignal,
): Promise<Proposal> {
  const { original, scope } = input
  const key = JSON.stringify([scope.vaultIdentity, original.id])
  if (drafting.has(key)) refuse('already-proposed')
  drafting.add(key)
  try {
    return await withSession(signal, deps.policy.timeoutMs, async session => {
      await deps.ready()
      const { publication, step } = await checkResearchStepForAction(scope, original, deps.repository)
      // 收錄步驟沒有可以改寫的內文；照筆記的方式改版會把它變成「往筆記追加段落」。
      if (step.type === 'moc.entry.add') refuse('membership-no-revise')
      const review = step.review!
      const { runId } = publication
      const prepared = await prepare(scope, runId, review.noteId ? [review.noteId] : [], deps, session)
      const chapters = prepared.chapters.filter(chapter => chapter.chapterId === review.chapter?.chapterId)
      if (review.chapter && !chapters.length) refuse('moc-unavailable')
      const previous = planStepOf(step)
      const context = contextOf(prepared, chapters, input.requestId, { note: input.note, history: input.history, previous })
      const request: PublicationRequest = {
        scope, runId, answerRevision: prepared.run.revision, requestId: input.requestId,
        requestedTargets: [...(review.noteId ? [`n:${review.noteId}`] : []), ...chapters.map(chapter => `c:${chapter.chapterId}`)],
      }
      const planned = revisedStep(await askCommander(request, 'revise', context, deps, session), previous)

      const publicationId = deps.newId()
      const revision = review.itemRevision + 1
      const drafted = await journalStep(publicationId, step.id, planned, prepared, deps, {
        itemRevision: revision, requestId: input.requestId,
        ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
        supersedes: { publicationId: publication.id, stepId: step.id, proposalKey: researchProposalKey(step.collectItemId!) },
      })
      // 只有文字換新：研究問題、研究員、模型、來源、指揮官與章節沿用被取代的那一版。
      const { title, body, itemRevision, requestId, conversationId, supersedes } = drafted.review!
      const next: ResearchPublicationStep = {
        ...drafted, dependsOn: [...step.dependsOn],
        review: {
          ...without(review, 'conversationId', 'supersedes'), title, body, itemRevision, requestId,
          ...(conversationId !== undefined ? { conversationId } : {}), supersedes: supersedes!,
        },
      }
      return withOutboxLock(scope, async () => {
        // 問指揮官的期間，舊步驟可能已經被別處決定。
        await checkResearchStepForAction(scope, original, deps.repository)
        const created = await commitAndSubmit({
          id: publicationId, scope: { ...scope }, runId, revision, authorRole: 'commander',
          authorAgentId: publication.authorAgentId, steps: [next], sourceIds: [...publication.sourceIds], createdAt: deps.now(),
        }, deps, session)
        try {
          await supersedeResearchStep(scope, publication.id, step.id, publicationId, deps)
        } catch (error) {
          await abandonResearchStep(scope, publicationId, step.id, deps)
          const decided = error instanceof ResearchError && error.code === 'STALE_REVISION'
          throw new ResearchProposalRefusedError(decided ? 'decided' : 'submit-failed', error)
        }
        return toResearchProposal(created, step.id)
      })
    })
  } finally {
    drafting.delete(key)
  }
}
