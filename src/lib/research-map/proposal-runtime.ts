// Fork（almanac ALMNC-96.8／P08）：指揮官提案的預設接線（App 用的那一份依賴）。邏輯在 proposals.ts／outbox.ts；
// 這裡只決定每個邊界接到哪裡。
import { getCurrentWindow } from '@tauri-apps/api/window'
import { createTranslator } from 'next-intl'
import { DEFAULT_LOCALE, LANGUAGE_STORAGE_KEY, loadMessagesWithFallback, normalizeLocale } from '@/i18n/config'
import { ROLE_INSTRUCTIONS } from '@/lib/agents/instructions'
import { contentVersion } from '@/lib/ops/version'
import useMocStore from '@/stores/moc'
import { useResearchMapStore, type ResearchScopeDeps } from '@/stores/research-map'
import useVaultIndexStore from '@/stores/vault-index'
import { isResearchMapAvailableNow } from './availability'
import { createCollectCardPort } from './collect-cards'
import { createResearchModelAdapter } from './model-adapter'
import { reconcileResearchOutbox } from './outbox'
import { researchContinuationBlock } from './coordinator'
import { researchProposalKey } from './proposal-adapter'
import { draftResearchPublication, hasLiveProposal, ResearchProposalRefusedError, type ProposalDeps } from './proposals'
import type { ResearchPublication, ResearchScope } from './types'
import { materialsMatch, researchRuntimeDeps, startResearchRecovery } from './runtime'
import { inspectResearchRoot } from './root'
import { currentResearchScope, resolveResearchNotes } from './scope'
import { watchResearchScope } from './scope-watch'

/** 工作稿所屬 MOC 目前可以收錄的章節：有 C 編號、不是尚未分章、沒長成新 MOC。MOC 不在目前筆記庫的索引裡就是 null。 */
export const researchChapters: ProposalDeps['chapters'] = async (_scope, mocId) => {
  const index = useVaultIndexStore.getState()
  const moc = useMocStore.getState().mocs.find(item => item.isMoc && item.id === mocId && item.path && index.notes.has(item.path))
  if (!moc) return null
  return {
    mocTitle: moc.name,
    chapters: moc.chapters.flatMap(chapter => chapter.id && !chapter.unsorted && !chapter.grownInto
      ? [{ chapterId: chapter.id, title: chapter.title }] : []),
  }
}

/** 可補充筆記的完整原文；定位不到或讀到的版本和解析時不同的不回。 */
export const researchProposalNotes: ProposalDeps['readNotes'] = async (scope, noteIds) => {
  const snapshot = await resolveResearchNotes(scope, noteIds)
  const { readNote } = await import('@/lib/daily/note-io')
  const notes = []
  for (const noteId of noteIds) {
    const note = snapshot.get(noteId)
    const content = note ? await readNote(note.path) : null
    if (note && content !== null && contentVersion(content) === note.contentHash) {
      notes.push({ noteId, title: note.title, path: note.path, content, versionHash: note.contentHash })
    }
  }
  return notes
}

let originLabel: (name: string) => string = name => name

async function loadLabels(): Promise<void> {
  try {
    const locale = typeof window === 'undefined' ? DEFAULT_LOCALE : normalizeLocale(window.localStorage?.getItem(LANGUAGE_STORAGE_KEY))
    const t = createTranslator({ locale, messages: await loadMessagesWithFallback(locale), namespace: 'researchMap.proposal' })
    originLabel = name => t('origin', { name })
  } catch (error) {
    console.warn('[research-map] proposal labels unavailable:', error)
  }
}

/** 研究範圍快照的預設依賴：身分用 canonical 解析，索引要是同一個根而且掃描完成（和研究圖載入同一套條件）。 */
const scopeDeps: ResearchScopeDeps = {
  // 對帳會寫收集項目：只在主視窗做。isResearchMapAvailableNow 成立時一定在桌面 Tauri 裡。
  available: () => typeof window !== 'undefined' && isResearchMapAvailableNow() && getCurrentWindow().label === 'main',
  scope: currentResearchScope,
  indexReady: async () => {
    const root = await inspectResearchRoot()
    const index = useVaultIndexStore.getState()
    return root.status === 'ok' && index.status === 'ready' && index.workspace === root.root.replace(/\\/g, '/').replace(/\/+$/, '')
  },
  reconcile: async scope => {
    const deps = researchProposalDeps()
    await deps.ready()
    await deps.cards.ready()
    const [{ reconcileResearchScope }, { appPublicationDeps }] = await Promise.all([
      import('./recovery-publication'), import('./publication-runtime'),
    ])
    await reconcileResearchScope(scope, appPublicationDeps(true))
    await reconcileResearchOutbox(scope, deps)
  },
}

/** 主視窗啟動時掛一次。 */
export const startResearchScopeWatch = () => watchResearchScope(scopeDeps)

/** 對帳沒完成時畫面上的「重試」。 */
export const retryResearchReconcile = () => useResearchMapStore.getState().refreshResearchScope(scopeDeps)

/** 研究結果上要不要有「交給指揮官」：研究完成且沒過期才行；已經有一份還算數的提案就改給前往工作台。 */
export async function researchHandoverState(
  scope: ResearchScope, runId: string,
): Promise<{ state: 'available' } | { state: 'blocked' } | { state: 'proposed'; itemKey?: string }> {
  const deps = researchProposalDeps()
  if (await researchContinuationBlock(scope, runId, deps)) return { state: 'blocked' }
  const publications = await deps.repository.listPublications(scope, runId)
  const live = publications.find(publication => hasLiveProposal([publication]))
  if (!live) return { state: 'available' }
  return { state: 'proposed', ...proposalItemKey(live) }
}

export function proposalItemKey(publication: ResearchPublication): { itemKey?: string } {
  const itemId = publication.steps.find(step => step.status === 'pending' && step.outboxState === 'submitted')?.collectItemId
  return itemId ? { itemKey: researchProposalKey(itemId) } : {}
}

/** 「交給指揮官」。範圍：研究用過的筆記（可以補充）與所屬 MOC 現有的章節（可以收錄）。每次都是新的 requestId。 */
export async function handResearchToCommander(scope: ResearchScope, runId: string, signal: AbortSignal): Promise<ResearchPublication> {
  const deps = researchProposalDeps()
  await deps.ready()
  const run = await deps.repository.getRun(scope, runId)
  const workspace = run ? await deps.repository.getWorkspace(scope, run.input.workspaceId) : null
  if (!run || !workspace) throw new ResearchProposalRefusedError('not-found')
  const moc = await deps.chapters(scope, workspace.mocId)
  return draftResearchPublication({
    scope, runId, answerRevision: run.revision, requestId: crypto.randomUUID(),
    requestedTargets: [
      ...run.input.materials.filter(material => material.kind === 'note').map(material => material.ref),
      ...(moc?.chapters.map(chapter => `c:${chapter.chapterId}`) ?? []),
    ],
  }, deps, signal)
}

let defaults: ProposalDeps | undefined

export function researchProposalDeps(): ProposalDeps {
  if (defaults) return defaults
  // 取用時順便掛上生命週期監看（換庫、關功能會中止提案）。
  const runtime = researchRuntimeDeps()
  const model = createResearchModelAdapter()
  const roster = async () => (await import('@/db/agents')).listAgentSettings()
  defaults = {
    repository: runtime.repository,
    currentScope: runtime.currentScope,
    enabled: runtime.enabled,
    policy: runtime.policy,
    now: runtime.now,
    newId: () => crypto.randomUUID(),
    ready: async () => {
      await startResearchRecovery()
      await loadLabels()
    },
    origin: name => originLabel(name),
    commander: async () => {
      const agent = (await roster()).find(item => item.role === 'commander' && item.enabled)
      if (!agent) return null
      const memory = await (await import('@/db/agent-memory')).loadAgentMemoryPrompt(agent).catch(error => {
        console.warn('[research-map] commander memory unavailable:', error)
        return ''
      })
      return { agentId: agent.id, name: agent.name, instructions: [ROLE_INSTRUCTIONS.commander, memory].filter(Boolean).join('\n\n') }
    },
    researcher: async () => {
      const agent = (await roster()).find(item => item.role === 'researcher' && item.enabled)
      return agent ? { agentId: agent.id, name: agent.name } : null
    },
    chapters: researchChapters,
    materialsCurrent: materialsMatch,
    readNotes: researchProposalNotes,
    checkModel: context => model.checkProposal(context),
    propose: model.propose,
    cards: createCollectCardPort({ quarantineScope: () => useResearchMapStore.getState().holdResearchCards() }),
  }
  return defaults
}
