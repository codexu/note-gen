// Fork（almanac ALMNC-96.8／P08）：研究出版 journal 到收集卡的 outbox。journal 是決策狀態的權威，收集只承載提案與卡片。
// 規則：先記 journal 才送卡；送不成先在 journal 記撤回，才把卡片拿掉；只有「outbox 還是 pending、步驟還是 pending、
// 沒有墓碑和維修標記」的步驟可以補送。同一筆記庫的送出和對帳排隊做，不互相踩。
import type { ResearchQuarantineEntry } from '@/lib/collect/persist'
import type { Proposal } from '@/lib/collect/types'
import { researchContinuationBlock } from './coordinator'
import { ResearchError } from './errors'
import { RESEARCH_CARD_CONFLICT, researchContentHash, toResearchProposal } from './proposal-adapter'
import type { ResearchRepository } from './repository'
import type { ResearchPublication, ResearchPublicationStep, ResearchScope } from './types'

/** 一張研究卡在收集裡的樣子：一個項目、一則提案。 */
export interface ResearchCollectItem {
  id: string
  createdAt: number
  state: 'ready'
  source: 'ai'
  input: { kind: 'text'; text: string; name: string }
  proposals: Array<Proposal & { status: 'wait' }>
}

/** 收集那一端（stores/collect 的研究專用入口）。公開的 collect 方法一律不能動研究卡。 */
export interface ResearchCardPort {
  /** 收集讀回來了而且寫得進去；否則丟錯。 */
  ready(): Promise<void>
  /**
   * 持久放進收集：回傳時已經存到磁碟、卡片才看得到。同 id 同內容可重送；不同內容丟 RESEARCH_CARD_CONFLICT。
   * stillAllowed 在放進記憶體前和存好之後各問一次。丟錯時卡片不可見。
   */
  publish(item: ResearchCollectItem, stillAllowed: () => Promise<boolean>): Promise<void>
  /** 只收 journal 已經記成撤回、取代或移除的步驟。存不進去就丟錯，卡片扣住不顯示。 */
  materializeRemoval(publication: ResearchPublication, stepId: string): Promise<void>
  materializeDecision?(publication: ResearchPublication, stepId: string): Promise<void>
  hold(itemId: string): void
  find(itemId: string): Proposal | null
  quarantine(): Promise<ResearchQuarantineEntry[]>
  /** 撤回沒有做完：這一庫的研究卡整批先收起來（reconciliationReady＝false），下次對帳完成才恢復。 */
  quarantineScope(): void
}

export interface ResearchOutboxDeps {
  repository: ResearchRepository
  cards: ResearchCardPort
  currentScope(): Promise<ResearchScope>
  enabled(): boolean
  now(): number
  /** 工作台上「來自…」顯示的來源名稱。 */
  origin(commanderName: string): string
}

const queues = new Map<string, Promise<unknown>>()

export function withOutboxLock<T>(scope: ResearchScope, operation: () => Promise<T>): Promise<T> {
  const result = (queues.get(scope.vaultIdentity) ?? Promise.resolve()).then(operation, operation)
  queues.set(scope.vaultIdentity, result.catch(() => undefined))
  return result
}

const isCardStep = (step: ResearchPublicationStep) => step.type === 'note.create' || step.type === 'note.edit' || step.type === 'moc.entry.add'
/** 卡片已經處理完的狀態。收集三天後清掉已處理的卡（DECIDED_KEEP_MS），不是壞掉；journal 照樣能復原。 */
const MIRRORED: ReadonlySet<ResearchPublicationStep['status']> = new Set(['applied', 'rejected', 'undone'])
/** 卡片不該再存在。 */
const isRetired = (step: ResearchPublicationStep) =>
  step.outboxState === 'withdrawn' || step.status === 'superseded' || step.status === 'removed' || Boolean(step.tombstone)

const findStep = (publication: ResearchPublication | null, stepId: string) => publication?.steps.find(step => step.id === stepId)

/**
 * 用版本 CAS 改一個步驟。change 回 null 表示不用改。和別的寫入撞版本就重讀再試；
 * 回傳最新的 publication。
 */
async function updateStep(
  scope: ResearchScope, publicationId: string, stepId: string, repository: ResearchRepository,
  change: (step: ResearchPublicationStep, publication: ResearchPublication) => Partial<ResearchPublication> & { step: ResearchPublicationStep } | null,
): Promise<ResearchPublication> {
  for (let attempt = 0; ; attempt++) {
    const publication = await repository.getPublication(scope, publicationId)
    const step = findStep(publication, stepId)
    if (!publication || !step) throw new ResearchError('NOT_FOUND')
    const next = change(step, publication)
    if (!next) return publication
    const { step: changed, ...patch } = next
    const updated: ResearchPublication = {
      ...publication, ...patch, revision: publication.revision + 1,
      steps: publication.steps.map(item => item.id === stepId ? changed : item),
    }
    try {
      await repository.savePublication(scope, updated, publication.revision)
      return updated
    } catch (error) {
      if (attempt >= 4 || !(error instanceof ResearchError) || error.code !== 'STALE_REVISION') throw error
    }
  }
}

/** 把已經撤回或被取代的卡片拿掉；拿不掉就把整個研究範圍收起來。 */
async function retireCard(publication: ResearchPublication, stepId: string, deps: ResearchOutboxDeps): Promise<void> {
  try {
    await deps.cards.materializeRemoval(publication, stepId)
  } catch (error) {
    console.error('[research-map] could not remove a withdrawn research card:', error)
    deps.cards.quarantineScope()
  }
}

/** 放棄送出一個步驟：先在 journal 記撤回，才拿掉卡片。journal 寫不進去時卡片扣住、研究範圍收起來。 */
export async function abandonResearchStep(
  scope: ResearchScope, publicationId: string, stepId: string, deps: ResearchOutboxDeps,
): Promise<void> {
  let publication: ResearchPublication
  try {
    publication = await updateStep(scope, publicationId, stepId, deps.repository, step =>
      step.outboxState === 'withdrawn' ? null : { step: { ...step, outboxState: 'withdrawn' } })
  } catch (error) {
    console.error('[research-map] could not withdraw a research submission:', error)
    const itemId = findStep(await deps.repository.getPublication(scope, publicationId).catch(() => null), stepId)?.collectItemId
    if (itemId) deps.cards.hold(itemId)
    deps.cards.quarantineScope()
    return
  }
  await retireCard(publication, stepId, deps)
}

/** 新版本持久存好之後，把舊步驟標成被取代，再拿掉舊卡。舊步驟已經有別的決定就丟 STALE_REVISION。 */
export async function supersedeResearchStep(
  scope: ResearchScope, publicationId: string, stepId: string, byPublicationId: string, deps: ResearchOutboxDeps,
): Promise<void> {
  const publication = await updateStep(scope, publicationId, stepId, deps.repository, (step, current) => {
    if (step.status === 'superseded') return null
    if (step.status !== 'pending') throw new ResearchError('STALE_REVISION')
    // 整份的每一步都不再待決定時，記下是哪一份取代了它。
    const allReplaced = current.steps.every(item => item.id === stepId || isRetired(item))
    return { step: { ...step, status: 'superseded' }, ...(allReplaced ? { supersededBy: byPublicationId } : {}) }
  })
  await retireCard(publication, stepId, deps)
}

function collectItemOf(publication: ResearchPublication, stepId: string, deps: ResearchOutboxDeps): ResearchCollectItem {
  const proposal = toResearchProposal(publication, stepId)
  const step = findStep(publication, stepId)!
  return {
    id: step.collectItemId!, createdAt: publication.createdAt, state: 'ready', source: 'ai',
    input: { kind: 'text', text: '', name: deps.origin(step.review!.commander.name) },
    proposals: [{ ...proposal, status: 'wait' }],
  }
}

/**
 * 研究卡唯一的送出方式：持久放進收集，成功才在 journal 記回條。失敗時撤回（journal 先、卡片後）再丟出原本的錯誤；
 * 不經 collect 的公開移除。呼叫端要先拿 withOutboxLock。
 */
export async function submitResearchCollectStep(
  scope: ResearchScope, publicationId: string, stepId: string, deps: ResearchOutboxDeps, stillAllowed: () => Promise<boolean>,
): Promise<void> {
  const publication = await deps.repository.getPublication(scope, publicationId)
  const step = findStep(publication, stepId)
  if (!publication || !step || publication.historical || step.status !== 'pending' || step.outboxState !== 'pending'
    || step.tombstone || step.repairState) throw new ResearchError('INVALID_VALUE')
  const item = collectItemOf(publication, stepId, deps)
  try {
    await deps.cards.publish(item, stillAllowed)
  } catch (error) {
    if (error instanceof Error && error.message === RESEARCH_CARD_CONFLICT) {
      // 同一個 id 已經有內容不同的卡：不覆蓋、不刪，標成待維修。
      await markRepair(scope, publicationId, stepId, 'card-conflict', deps)
    } else {
      await abandonResearchStep(scope, publicationId, stepId, deps)
    }
    throw error
  }
  try {
    await updateStep(scope, publicationId, stepId, deps.repository, current => current.outboxState !== 'pending' ? null : {
      step: {
        ...current, outboxState: 'submitted',
        submitReceipt: { collectItemId: item.id, proposalId: item.proposals[0].id, submittedAt: deps.now() },
      },
    })
  } catch (error) {
    // 卡片已經存好；回條下次對帳補上（在那之前動作前的 journal 比對會擋下這張卡）。
    console.error('[research-map] could not record a submit receipt:', error)
  }
}

async function markRepair(
  scope: ResearchScope, publicationId: string, stepId: string, reason: string, deps: ResearchOutboxDeps,
): Promise<void> {
  await updateStep(scope, publicationId, stepId, deps.repository, step =>
    step.repairState ? null : { step: { ...step, repairState: 'needs_repair', repairReason: reason } })
}

export interface ResearchReconcileSummary { submitted: string[]; removed: string[]; needsRepair: string[] }

/**
 * 啟動（或研究範圍就緒）時對帳這一庫：補送沒送完的、清掉已撤回或被取代的卡、標出送過卻不見或壞掉的。
 * 送出過的卡不見了不會自己長回來；有決定、被移除、撤回的步驟永遠不補。任何一步失敗就丟錯：呼叫端要讓研究卡保持不可見。
 */
export function reconcileResearchOutbox(scope: ResearchScope, deps: ResearchOutboxDeps): Promise<ResearchReconcileSummary> {
  return withOutboxLock(scope, async () => {
    const summary: ResearchReconcileSummary = { submitted: [], removed: [], needsRepair: [] }
    const assertCurrent = async () => {
      if ((await deps.currentScope()).vaultIdentity !== scope.vaultIdentity) throw new ResearchError('SCOPE_MISMATCH')
    }
    await assertCurrent()
    await deps.cards.ready()
    const quarantined = await deps.cards.quarantine()
    const publications = (await deps.repository.listExistingPublications(scope)).filter(item => !item.historical)

    const repair = async (publicationId: string, stepId: string, reason: string) => {
      await markRepair(scope, publicationId, stepId, reason, deps)
      summary.needsRepair.push(`${publicationId}:${stepId}`)
    }

    for (const listed of publications) {
      for (const { id: stepId } of listed.steps.filter(isCardStep)) {
        await assertCurrent()
        const publication = (await deps.repository.getPublication(scope, listed.id))!
        const step = findStep(publication, stepId)!
        if (!step.collectItemId || step.repairState) continue
        if (quarantined.some(entry => entry.publicationId === publication.id && entry.stepId === stepId)) {
          await repair(publication.id, stepId, 'quarantined')
          continue
        }
        const card = deps.cards.find(step.collectItemId)
        if (isRetired(step)) {
          if (card) {
            await retireCard(publication, stepId, deps)
            summary.removed.push(step.collectItemId)
          }
          continue
        }
        if (step.status !== 'pending') {
          if (card && step.review && researchContentHash(card) !== researchContentHash(toResearchProposal(publication, stepId))) {
            deps.cards.hold(step.collectItemId)
            await repair(publication.id, stepId, 'card-conflict')
            continue
          }
          if (step.outboxState === 'submitted' && !card && !MIRRORED.has(step.status)) {
            await repair(publication.id, stepId, 'card-missing')
            continue
          }
          if (MIRRORED.has(step.status) && card && deps.cards.materializeDecision) {
            await deps.cards.materializeDecision(publication, stepId)
          }
          continue
        }
        const matches = card && step.review && researchContentHash(card) === researchContentHash(toResearchProposal(publication, stepId))
        if (card && !matches) {
          deps.cards.hold(step.collectItemId)
          await repair(publication.id, stepId, 'card-conflict')
          continue
        }
        if (step.outboxState === 'submitted') {
          if (!card) await repair(publication.id, stepId, 'card-missing')
          continue
        }
        if (!step.review) continue
        // 還沒送完：研究對象仍成立才補送，否則撤回。換庫或功能關閉是暫時的，整次對帳停下來。
        const parent = step.type === 'moc.entry.add' ? publication.steps.find(item => step.dependsOn.includes(item.id)) : undefined
        const block = step.type === 'moc.entry.add'
          ? (parent?.status === 'applied' ? null : 'stale-input')
          : await researchContinuationBlock(scope, publication.runId, deps)
        if (block === 'scope-changed' || block === 'feature-disabled') throw new ResearchError('SCOPE_MISMATCH', block)
        if (block) {
          await abandonResearchStep(scope, publication.id, stepId, deps)
          continue
        }
        await submitResearchCollectStep(scope, publication.id, stepId, deps, async () => {
          await assertCurrent()
          return deps.enabled()
        })
        summary.submitted.push(step.collectItemId)
      }
    }

    // 再次討論中途停下：新版本已經送出、舊步驟還沒標成被取代。
    for (const listed of publications) {
      const publication = (await deps.repository.getPublication(scope, listed.id))!
      for (const step of publication.steps) {
        const previous = step.review?.supersedes
        if (!previous || step.outboxState !== 'submitted') continue
        const old = findStep(await deps.repository.getPublication(scope, previous.publicationId), previous.stepId)
        if (old?.status === 'pending') await supersedeResearchStep(scope, previous.publicationId, previous.stepId, publication.id, deps)
      }
    }
    return summary
  })
}
