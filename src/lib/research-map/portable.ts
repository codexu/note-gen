// 研究工作稿的可攜備份（ALMNC-96.2）：只做解析、預覽與轉換，不碰資料庫；套用走 ResearchRepository.importBundle。
// 匯入的 JSON 一律當資料：格式裡沒有的欄位丟掉（匯出時也是，所以金鑰、taskId 之類的執行期內容帶不出去），
// 轉換後的出版 journal 一律是唯讀歷史，沒有任何一步能在目標庫被接受。
import { z } from 'zod'
import { contentVersion } from '@/lib/ops/version'
import { isId } from '@/lib/v3-model/identity'
import { ResearchError } from './errors'
import { researchStepReviewSchema } from './proposal-adapter'
import type {
  ResearchBaseline, ResearchBundle, ResearchEvidence, ResearchPublication, ResearchPublicationStep, ResearchQuestion, ResearchRun,
  ResearchScope, ResearchStepReview, ResearchStepStatus, ResearchVersionMismatch, ResearchWorkspace,
} from './types'
import { without } from './without'

/** 目標庫裡 MOC／筆記目前的版本（編號 → contentVersion）；沒有或讀不到是 null 或不放。 */
export type ResearchTargetVersions = Readonly<Record<string, string | null>>

export interface ImportOptions {
  /** 來源是別的筆記庫時必須明確同意改綁，否則回 SCOPE_MISMATCH。 */
  rebind?: boolean
  targetVersions: ResearchTargetVersions
  /** targetVersions 裡是 null、但只是「現在讀不到」而不是確定缺檔的編號（P06）。 */
  undetermined?: ReadonlySet<string>
  now: number
  newId?: () => string
}

export interface ResearchImportPreview {
  sourceScope: ResearchScope; targetScope: ResearchScope; foreign: boolean; sourceWorkspaceId: string; mocId: string
  counts: { questions: number; runs: number; evidence: number; publications: number }
  /** 匯入後會標成 interrupted 的 run。 */
  unfinishedRunIds: string[]
  /** 匯入後會變成 superseded（唯讀）的未決步驟。 */
  undecidedSteps: Array<{ publicationId: string; stepId: string; status: ResearchStepStatus }>
  /** 呼叫端要在目標庫讀哪些筆記版本（另加 mocId）。 */
  requiredNoteIds: string[]
  /** 沒給 targetVersions 時是 null。 */
  mismatches: ResearchVersionMismatch[] | null
}

const UNDECIDED: ReadonlySet<ResearchStepStatus> = new Set(['pending', 'applying', 'partial', 'conflict', 'interrupted'])
const UNFINISHED: ReadonlySet<ResearchRun['status']> = new Set(['queued', 'running'])

const id = z.string().min(1)
const count = z.number().int().nonnegative()
const time = z.number()
const scope = z.object({ vaultIdentity: id })
const parentRef = z.custom<ResearchQuestion['parentRef']>(value => typeof value === 'string' && /^[mcq]:./.test(value))
const material = z.object({ ref: id, kind: z.enum(['note', 'source']), versionHash: z.string(), excerpt: z.string().optional() })
const noteVersion = z.object({ id, contentHash: z.string().nullable() })
const baselineSchema = z.object({ moc: noteVersion, notes: z.array(noteVersion) })
const conflict = z.object({
  reason: z.enum(['version-mismatch', 'version-unreadable']), detectedAt: time,
  mismatches: z.array(z.object({ id, expected: z.string().nullable(), actual: z.string().nullable() })),
})
// importOrigin.verifiedAt 刻意不在格式裡（P06）：它只代表「在這個筆記庫驗過」，匯出時丟掉，匯到哪裡都要重新驗。
const importOrigin = z.object({ sourceWorkspaceId: id, sourceVaultIdentity: id, importedAt: time, runIds: z.array(id), baseline: baselineSchema })
const workspaceSchema = z.object({
  id, schemaVersion: z.literal(1), scope, mocId: id, revision: count,
  questions: z.array(z.object({ id, parentRef, text: z.string(), origin: z.enum(['manual', 'suggested']) })),
  layout: z.record(z.string(), z.object({ x: z.number().optional(), y: z.number().optional(), collapsed: z.boolean() })),
  selectedMaterials: z.array(material), createdAt: time, updatedAt: time,
  conflict: conflict.optional(), importOrigin: importOrigin.optional(),
})
const answer = z.object({
  summary: z.string(),
  claims: z.array(z.object({ text: z.string(), stance: z.enum(['supports', 'contradicts', 'uncertain']), evidenceIds: z.array(id) })),
  gaps: z.array(z.string()), sufficiency: z.enum(['sufficient', 'insufficient']),
})
// taskId 刻意不在格式裡：它指向來源機器上的執行中任務。
const modelInfo = z.object({ provider: z.string(), model: z.string() })
const runSchema = z.object({
  id, revision: count,
  sourceFailures: z.array(z.object({ url: z.string(), stage: z.enum(['url', 'capture']), code: z.string() })).optional(),
  provenance: z.object({ answerModel: modelInfo.optional(), searchProvider: z.string().optional() }).optional(),
  input: z.object({
    runId: id, requestId: id, workspaceId: id, scope, nodeId: z.string(), inputRevision: count, inputHash: z.string(), selectionHash: z.string().optional(),
    mode: z.enum(['selected', 'public-web']), intent: z.enum(['research', 'expand', 'propose']), question: z.string(),
    materials: z.array(material), frozenText: z.string(),
  }),
  status: z.enum(['queued', 'running', 'ready', 'insufficient', 'unavailable', 'failed', 'cancelled', 'interrupted', 'stale']),
  stopReason: z.string().optional(), answer: answer.optional(), evidenceIds: z.array(id), createdAt: time, updatedAt: time,
})
const evidenceSchema = z.object({
  id, runId: id, sourceId: z.string().optional(), noteId: z.string().optional(), versionHash: z.string(), url: z.string().optional(),
  title: z.string(), quote: z.string(), checkedAt: time, check: z.enum(['selected_note', 'page_match', 'metadata_only', 'unverified']),
})
const stepStatus = z.enum(['pending', 'applying', 'applied', 'partial', 'conflict', 'rejected', 'interrupted', 'superseded', 'undone', 'removed'])
const stepSchema = z.object({
  id, type: z.enum(['note.create', 'note.edit', 'moc.entry.add']), targetRef: z.string(), status: stepStatus,
  beforeHash: z.string().nullable(), afterHash: z.string().nullable(), before: z.string().nullable(), after: z.string().nullable(),
  opIds: z.array(z.string()), dependsOn: z.array(id), outboxState: z.enum(['pending', 'submitted', 'withdrawn']),
  preparedNoteId: id.optional(), preparedPath: id.optional(), batchId: id.optional(),
  reviewedBefore: z.string().nullable().optional(), reviewedAfter: z.string().optional(),
  metadataPending: z.boolean().optional(), indexed: z.boolean().optional(), sourcesLinked: z.boolean().optional(),
  membershipPending: z.boolean().optional(),
  review: researchStepReviewSchema.optional(),
  collectItemId: id.optional(), proposalId: id.optional(),
  submitReceipt: z.object({ collectItemId: id, proposalId: id, submittedAt: time }).optional(),
  tombstone: z.object({ removedAt: time }).optional(),
  repairState: z.literal('needs_repair').optional(), repairReason: z.string().optional(), importedStatus: stepStatus.optional(),
})
const publicationSchema = z.object({
  id, scope, runId: id, revision: count, authorRole: z.literal('commander'), authorAgentId: z.string(),
  steps: z.array(stepSchema), sourceIds: z.array(z.string()), supersededBy: id.optional(), createdAt: time,
  historical: z.object({ sourcePublicationId: id, sourceVaultIdentity: id, importedAt: time }).optional(),
})
const bundleSchema = z.object({
  format: z.literal('almanac-research'), version: z.literal(1), workspace: workspaceSchema, runs: z.array(runSchema),
  evidence: z.array(evidenceSchema), publications: z.array(publicationSchema), baseline: baselineSchema,
})

// 型別多了欄位而格式沒跟上，匯出入會默默掉資料：讓它在型別檢查就失敗。
type Covered<Type, Schema extends z.ZodType> = Exclude<keyof Type, keyof z.infer<Schema>> extends never ? true : false
type AllCovered<Checks extends true[]> = Checks
export type ResearchFormatCoverage = AllCovered<[
  Covered<ResearchWorkspace, typeof workspaceSchema>, Covered<Omit<ResearchRun, 'taskId'>, typeof runSchema>,
  Covered<ResearchRun['input'], typeof runSchema.shape.input>, Covered<ResearchEvidence, typeof evidenceSchema>,
  Covered<ResearchPublication, typeof publicationSchema>, Covered<ResearchPublicationStep, typeof stepSchema>,
]>

const invalid = () => new ResearchError('INVALID_BUNDLE')

function unique(values: readonly string[]) {
  return new Set(values).size === values.length
}

const noteIdOf = (ref: string) => ref.replace(/^n:/, '')

/** 工作稿、凍結輸入與證據引用到的筆記：基準版本一定要涵蓋。匯出端用它決定要讀哪些筆記版本。 */
export function requiredNoteIds({ workspace, runs, evidence }: Pick<ResearchBundle, 'workspace' | 'runs' | 'evidence'>): string[] {
  const materials = [workspace, ...runs.map(run => ({ selectedMaterials: run.input.materials }))]
    .flatMap(owner => owner.selectedMaterials)
    .filter(item => item.kind === 'note')
    .map(item => noteIdOf(item.ref))
    .filter(noteId => isId(noteId, 'N'))
  return [...new Set([...materials, ...evidence.flatMap(item => item.noteId ? [item.noteId] : [])])]
}

/** 版本、形狀與內部引用都對才回傳；回傳值只含格式裡的欄位。 */
function validate(value: unknown): ResearchBundle {
  if (!value || typeof value !== 'object') throw invalid()
  const head = value as { format?: unknown; version?: unknown; workspace?: { schemaVersion?: unknown } | null }
  if (head.format !== 'almanac-research') throw invalid()
  if (head.version !== 1 || (head.workspace && head.workspace.schemaVersion !== 1)) throw new ResearchError('UNSUPPORTED_VERSION')
  const result = bundleSchema.safeParse(value)
  if (!result.success) throw invalid()
  const bundle: ResearchBundle = result.data
  const { workspace, runs, evidence, publications, baseline } = bundle
  const sameVault = (other: ResearchScope) => other.vaultIdentity === workspace.scope.vaultIdentity
  const runIds = new Set(runs.map(run => run.id))
  const noteIds = baseline.notes.map(note => note.id)
  const ok = [runs, evidence, publications].every(rows => unique(rows.map(row => row.id)))
    && runs.every(run => sameVault(run.input.scope) && run.input.runId === run.id && run.input.workspaceId === workspace.id)
    && evidence.every(item => runIds.has(item.runId))
    && publications.every(item => sameVault(item.scope) && runIds.has(item.runId) && unique(item.steps.map(step => step.id)))
    && baseline.moc.id === workspace.mocId && unique(noteIds)
    && requiredNoteIds(bundle).every(noteId => noteIds.includes(noteId))
  if (!ok) throw invalid()
  return bundle
}

function parse(raw: string): ResearchBundle {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw invalid()
  }
  return validate(value)
}

/** importBundle 的守門：只有 importResearchWorkspace 轉換出來的形狀（唯讀歷史、沒有待執行的東西）能寫進資料庫。 */
export function validateImportedBundle(value: ResearchBundle): ResearchBundle {
  let bundle: ResearchBundle
  try {
    bundle = validate(value)
  } catch (error) {
    throw new ResearchError('INVALID_IMPORT', error)
  }
  const imported = bundle.workspace.importOrigin?.runIds
  const inert = imported !== undefined && imported.length === bundle.runs.length
    && bundle.runs.every(run => imported.includes(run.id) && !UNFINISHED.has(run.status))
    && bundle.publications.every(publication => publication.historical && publication.steps.every(step =>
      !UNDECIDED.has(step.status) && step.outboxState === 'withdrawn' && step.opIds.length === 0
      && !step.collectItemId && !step.proposalId && !step.submitReceipt && !step.repairState))
  if (!inert) throw new ResearchError('INVALID_IMPORT')
  return bundle
}

export function researchBaseline(
  moc: { id: string; content: string | null }, notes: ReadonlyArray<{ id: string; content: string | null }>,
): ResearchBaseline {
  const version = (item: { id: string; content: string | null }) => ({ id: item.id, contentHash: contentVersion(item.content) })
  return { moc: version(moc), notes: notes.map(version) }
}

/** 只拿基準和目標庫比；任一邊沒有版本就無法確認，算失配。 */
export function researchBaselineMismatches(baseline: ResearchBaseline, target: ResearchTargetVersions): ResearchVersionMismatch[] {
  return [baseline.moc, ...baseline.notes].flatMap(({ id: noteId, contentHash }) => {
    const actual = Object.hasOwn(target, noteId) ? target[noteId] : null
    return contentHash !== null && actual === contentHash ? [] : [{ id: noteId, expected: contentHash, actual }]
  })
}

export function exportResearchWorkspace(bundle: ResearchBundle): string {
  return JSON.stringify(validate(bundle), null, 2)
}

export function previewResearchImport(raw: string, target: ResearchScope, targetVersions?: ResearchTargetVersions): ResearchImportPreview {
  const bundle = parse(raw)
  const { workspace, runs, evidence, publications } = bundle
  return {
    sourceScope: workspace.scope, targetScope: { ...target }, foreign: workspace.scope.vaultIdentity !== target.vaultIdentity,
    sourceWorkspaceId: workspace.id, mocId: workspace.mocId,
    counts: { questions: workspace.questions.length, runs: runs.length, evidence: evidence.length, publications: publications.length },
    unfinishedRunIds: runs.filter(run => UNFINISHED.has(run.status)).map(run => run.id),
    undecidedSteps: publications.flatMap(publication => publication.steps.filter(step => UNDECIDED.has(step.status))
      .map(step => ({ publicationId: publication.id, stepId: step.id, status: step.status }))),
    requiredNoteIds: requiredNoteIds(bundle),
    mismatches: targetVersions ? researchBaselineMismatches(bundle.baseline, targetVersions) : null,
  }
}

function newIds(rows: ReadonlyArray<{ id: string }>, newId: () => string) {
  return new Map(rows.map(row => [row.id, newId()]))
}

/** 未決的步驟改成 superseded（原狀態留在 importedStatus）；收集 id、回條、ops 與維修標記屬於來源庫，一律拿掉。 */
function toHistory(step: ResearchPublicationStep, evidenceRefs: (refs: string[]) => string[]): ResearchPublicationStep {
  return {
    ...without(step, 'collectItemId', 'proposalId', 'submitReceipt', 'repairState', 'repairReason', 'review',
      'preparedNoteId', 'preparedPath', 'batchId', 'metadataPending', 'indexed', 'sourcesLinked', 'membershipPending', 'reviewedBefore', 'reviewedAfter'),
    status: UNDECIDED.has(step.status) ? 'superseded' : step.status,
    importedStatus: step.importedStatus ?? step.status, outboxState: 'withdrawn', opIds: [],
    ...(step.review ? { review: historicalReview(step.review, evidenceRefs) } : {}),
  }
}

/** 審核內容保留給人看；證據改用匯入後的新 id，指向來源庫收集卡的 supersedes 拿掉。 */
function historicalReview(review: ResearchStepReview, evidenceRefs: (refs: string[]) => string[]): ResearchStepReview {
  return {
    ...without(review, 'supersedes'),
    evidenceIds: evidenceRefs(review.evidenceIds),
    sources: review.sources.map(source => ({ ...source, evidenceId: evidenceRefs([source.evidenceId])[0] })),
  }
}

/**
 * 轉成目標庫的新副本：工作稿、run、證據、出版全部換新 id（同庫同 UUID 也不覆蓋）。
 * 來源是同一個 identity 也一樣只當唯讀歷史（預設庫在每台機器都叫 default:article）。原匯出文字不改。
 */
export function importResearchWorkspace(raw: string, target: ResearchScope, options: ImportOptions): ResearchBundle {
  const source = parse(raw)
  const sourceVaultIdentity = source.workspace.scope.vaultIdentity
  if (!target.vaultIdentity || (sourceVaultIdentity !== target.vaultIdentity && !options.rebind)) throw new ResearchError('SCOPE_MISMATCH')
  const newId = options.newId ?? (() => crypto.randomUUID())
  const workspaceId = newId()
  const runIds = newIds(source.runs, newId)
  const evidenceIds = newIds(source.evidence, newId)
  const publicationIds = newIds(source.publications, newId)
  const evidenceRefs = (refs: string[]) => refs.map(ref => evidenceIds.get(ref) ?? ref)

  const runs = source.runs.map((run): ResearchRun => {
    const runId = runIds.get(run.id)!
    return {
      ...run, id: runId,
      input: { ...run.input, runId, workspaceId, requestId: newId(), scope: { ...target } },
      status: UNFINISHED.has(run.status) ? 'interrupted' : run.status,
      evidenceIds: evidenceRefs(run.evidenceIds),
      ...(run.answer ? { answer: { ...run.answer, claims: run.answer.claims.map(claim => ({ ...claim, evidenceIds: evidenceRefs(claim.evidenceIds) })) } } : {}),
    }
  })

  const publications = source.publications.map((publication): ResearchPublication => {
    const successor = publication.supersededBy === undefined ? undefined : publicationIds.get(publication.supersededBy)
    return {
      ...without(publication, 'supersededBy'), id: publicationIds.get(publication.id)!, runId: runIds.get(publication.runId)!, scope: { ...target },
      steps: publication.steps.map(step => toHistory(step, evidenceRefs)),
      ...(successor ? { supersededBy: successor } : {}),
      historical: { sourcePublicationId: publication.id, sourceVaultIdentity, importedAt: options.now },
    }
  })

  const mismatches = researchBaselineMismatches(source.baseline, options.targetVersions)
  // 全部一致＝匯入當下就驗過了。失配全都只是現在讀不到＝不凍結也不記，留給啟動重驗。只要有一項確定失配就照樣凍結。
  const confirmed = mismatches.some(item => !(item.actual === null && options.undetermined?.has(item.id)))
  const workspace: ResearchWorkspace = {
    ...without(source.workspace, 'conflict', 'importOrigin'), id: workspaceId, scope: { ...target }, updatedAt: options.now,
    importOrigin: {
      sourceWorkspaceId: source.workspace.id, sourceVaultIdentity, importedAt: options.now,
      runIds: runs.map(run => run.id), baseline: source.baseline,
      ...(mismatches.length ? {} : { verifiedAt: options.now }),
    },
    ...(confirmed ? { conflict: { reason: 'version-mismatch', mismatches, detectedAt: options.now } } : {}),
  }

  return {
    ...source, workspace, runs, publications,
    evidence: source.evidence.map(item => ({ ...item, id: evidenceIds.get(item.id)!, runId: runIds.get(item.runId)! })),
  }
}
