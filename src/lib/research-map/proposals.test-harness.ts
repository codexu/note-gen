// ALMNC-96.8（P08）測試用：真的研究庫（node:sqlite）＋真的任務中心跑出一份完成的研究，真的 collect store 與模型接點（含嚴格解析）。
// 假的只有邊界：store.json、模型的回覆文字、角色表、MOC 章節與筆記內容。不呼叫任何真實模型。
// 使用端要自己 vi.mock('@tauri-apps/plugin-store')，並把 collect store 傳進來。
import { vi } from 'vitest'
import type useCollectStoreType from '@/stores/collect'
import { createCollectCardPort } from './collect-cards'
import { startResearch } from './coordinator'
import { createResearchHarness, flush, NOTE, SCOPE, type ResearchHarness } from './lifecycle.test-harness'
import { createResearchModelAdapter } from './model-adapter'
import type { ProposalDeps } from './proposals'
import { createResearchTaskRunner } from './task-runner'
import type { PublicationRequest, ResearchEvidence, ResearchRun } from './types'

export const NOTE_ID = NOTE.ref.slice(2)
export const NOTE_PATH = '筆記/步行筆記.md'
export const NOTE_RAW = `---\nid: ${NOTE_ID}\n---\n# 步行筆記\n\n內文\n`
export const CHAPTER_ID = 'C-20261127-000000-BBBB'
export const MOC_ID = 'M-20261127-000000-AAAA'

export async function createProposalHarness(collect: typeof useCollectStoreType, input: { evidenceCheck?: ResearchEvidence['check'] } = {}) {
  const h: ResearchHarness = await createResearchHarness()
  h.center.registerRunner('research', createResearchTaskRunner(h.deps))
  const frozen = await h.freeze('w1')
  const { runId } = await startResearch(frozen, h.deps)
  await flush()
  const run: ResearchRun = await h.run(runId)
  const [evidence] = await h.repo.listEvidence(SCOPE, runId)
  void input

  const reply = { value: '' }
  const plan = {
    create: (over: Record<string, unknown> = {}) => ({
      type: 'note.create', title: '步行與心血管風險', body: '每天步行和較低的心血管風險相關。', evidenceIds: [evidence.id], ...over,
    }),
    edit: (over: Record<string, unknown> = {}) => ({
      type: 'note.edit', noteId: NOTE_ID, append: '補充：步數越多風險越低。', evidenceIds: [evidence.id], ...over,
    }),
    reply: (...steps: unknown[]) => { reply.value = JSON.stringify({ steps }) },
  }
  plan.reply(plan.create())
  const ask = vi.fn<(prompt: string, signal: AbortSignal) => Promise<string>>(async () => reply.value)
  const model = createResearchModelAdapter({
    settings: async () => ({ key: 'k', title: '供應者甲', model: 'writer-1', baseURL: 'https://model.test/v1' }) as never,
    contextWindow: async () => 200_000,
    ask,
  })
  const commander = { current: { agentId: 'mia', name: 'Mia', instructions: '指揮官指示' } as Awaited<ReturnType<ProposalDeps['commander']>> }
  const scopeHidden = vi.fn()
  let nextId = 0
  const deps: ProposalDeps = {
    repository: h.repo,
    currentScope: async () => h.state.scope,
    enabled: () => h.state.enabled,
    ready: async () => {},
    policy: h.deps.policy,
    now: () => h.state.clock,
    newId: () => `pub-${++nextId}`,
    commander: async () => commander.current,
    researcher: async () => ({ agentId: 'nora', name: 'Nora' }),
    chapters: vi.fn(async () => ({ mocTitle: '健康', chapters: [{ chapterId: CHAPTER_ID, title: '運動' }] })),
    materialsCurrent: vi.fn(async () => true),
    readNotes: vi.fn(async (_scope, noteIds: readonly string[]) => noteIds.filter(id => id === NOTE_ID)
      .map(noteId => ({ noteId, title: '步行筆記', path: NOTE_PATH, content: NOTE_RAW, versionHash: NOTE.versionHash }))),
    checkModel: vi.fn(async context => model.checkProposal(context)),
    propose: model.propose,
    cards: createCollectCardPort({ quarantineScope: scopeHidden }),
    origin: name => `${name} · 研究提案`,
  }
  let requests = 0
  const request = (over: Partial<PublicationRequest> = {}): PublicationRequest => ({
    scope: SCOPE, runId, answerRevision: run.revision, requestedTargets: [NOTE.ref, `c:${CHAPTER_ID}`],
    requestId: `request-${++requests}`, ...over,
  })
  return {
    h, run, runId, evidence, deps, plan, reply, ask, commander, request, scopeHidden, collect,
    publications: () => h.repo.listPublications(SCOPE),
    cards: () => collect.getState().items,
    charged: () => h.db.rows<{ operation: string, request_id: string }>(
      "select operation, request_id from research_budget where operation <> 'research' order by rowid"),
  }
}

export type ProposalHarness = Awaited<ReturnType<typeof createProposalHarness>>
