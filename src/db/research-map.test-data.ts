// ALMNC-96.2 測試資料：只組出公開型別的值，寫入一律透過 repository。
import type { ResearchEvidence, ResearchPublication, ResearchPublicationStep, ResearchRun, ResearchScope } from '@/lib/research-map/types'

export function researchRun(scope: ResearchScope, id: string, workspaceId: string, over: Partial<ResearchRun> = {}): ResearchRun {
  return {
    id, revision: 0, status: 'running', evidenceIds: [], createdAt: 1000, updatedAt: 1000,
    input: {
      runId: id, requestId: `request-${id}`, workspaceId, scope: { ...scope }, nodeId: 'm:M-20261127-000000-AAAA', inputRevision: 0,
      inputHash: 'hash', mode: 'selected', intent: 'research', question: '研究問題', materials: [], frozenText: '凍結內容',
    },
    ...over,
  }
}

export function researchEvidence(id: string, runId: string, over: Partial<ResearchEvidence> = {}): ResearchEvidence {
  return { id, runId, versionHash: 'v1', title: '來源標題', quote: '引文', checkedAt: 1000, check: 'page_match', ...over }
}

export function researchStep(publicationId: string, id: string, over: Partial<ResearchPublicationStep> = {}): ResearchPublicationStep {
  return {
    id, type: 'note.create', targetRef: `note:${id}`, status: 'pending', beforeHash: null, afterHash: 'after', before: null, after: `內容 ${id}`,
    opIds: [], dependsOn: [], outboxState: 'pending',
    collectItemId: `research:${publicationId}:${id}:r0`, proposalId: `research:${publicationId}:${id}:r0:proposal`,
    ...over,
  }
}

export function researchPublication(scope: ResearchScope, id: string, runId: string, over: Partial<ResearchPublication> = {}): ResearchPublication {
  return {
    id, scope: { ...scope }, runId, revision: 0, authorRole: 'commander', authorAgentId: 'agent', sourceIds: [], createdAt: 1000,
    steps: [researchStep(id, 's1')], ...over,
  }
}
