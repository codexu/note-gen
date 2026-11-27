// Fork（almanac ALMNC-96.8／P08）：指揮官提案的預設接線（App 用的那一份依賴）。邏輯在 proposals.ts／outbox.ts；
// 這裡只決定每個邊界接到哪裡。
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
import type { ProposalDeps } from './proposals'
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
  available: isResearchMapAvailableNow,
  scope: currentResearchScope,
  indexReady: async () => {
    const root = await inspectResearchRoot()
    const index = useVaultIndexStore.getState()
    return root.status === 'ok' && index.status === 'ready' && index.workspace === root.root.replace(/\\/g, '/').replace(/\/+$/, '')
  },
  reconcile: async scope => {
    const deps = researchProposalDeps()
    await deps.ready()
    await reconcileResearchOutbox(scope, deps)
  },
}

/** 主視窗啟動時掛一次。 */
export const startResearchScopeWatch = () => watchResearchScope(scopeDeps)

/** 對帳沒完成時畫面上的「重試」。 */
export const retryResearchReconcile = () => useResearchMapStore.getState().refreshResearchScope(scopeDeps)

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
