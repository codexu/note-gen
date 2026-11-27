import type { OpContext } from '@/lib/ops/types'
import { capturePath, noteFileName } from '@/lib/home/capture'
import { noteExists } from '@/lib/daily/note-io'
import { newId } from '@/lib/v3-model/identity'
import { currentWorkspaceIdentity, readOrganizeNote, replaceOrganizeNote } from '@/lib/organize/vault-io'
import { opsService } from '@/lib/ops/runtime'
import { opsStore } from '@/db/ops'
import { recordId, idExists } from '@/db/id-index'
import { linkAcceptedOutputs } from '@/lib/commander/consolidate'
import useDailySettingsStore from '@/stores/daily-settings'
import { materializeResearchDecision } from '@/stores/collect'
import { withResearchEditorMutation, markResearchEditorMutation } from './editor-safety'
import { acceptResearchStep, type PublicationDeps } from './publication'
import { researchProposalDeps } from './proposal-runtime'
import { isResearchMapAvailableNow } from './availability'
import { currentResearchSettingsKey, researchProjectionContext, useResearchMapStore } from '@/stores/research-map'
import type { ResearchProposalRef } from './types'

export function appPublicationDeps(): PublicationDeps {
  const research = researchProposalDeps()
  return {
    repository: research.repository,
    currentScope: research.currentScope,
    ready: scope => {
      const state = useResearchMapStore.getState()
      const context = researchProjectionContext(state.scopeSnapshot, state.reconciledEpoch, currentResearchSettingsKey())
      return isResearchMapAvailableNow() && Boolean(context.reconciliationReady && context.currentResearchScope?.vaultIdentity === scope.vaultIdentity)
    },
    read: (path, scope) => readOrganizeNote(path, scope.vaultIdentity),
    write: (path, scope, before, after) => replaceOrganizeNote(path, scope.vaultIdentity, before, after),
    reserveNote: async (title, scope) => {
      if (await currentWorkspaceIdentity() !== scope.vaultIdentity) throw new Error('SCOPE_MISMATCH')
      await useDailySettingsStore.getState().initSettings()
      const folder = useDailySettingsStore.getState().inboxFolder
      const id = await newId('N', new Date(), { exists: idExists })
      const name = noteFileName(title, new Date())
      for (let attempt = 0; attempt < 50; attempt++) {
        const path = capturePath(folder, name, attempt)
        if (!await noteExists(path)) return { id, path }
      }
      throw new Error('RESEARCH_NOTE_PATH_EXHAUSTED')
    },
    withResearchEditorMutation,
    markMutation: path => markResearchEditorMutation(path),
    listBatch: batchId => opsStore.listBatch(batchId),
    recordOps: async (inputs, context) => (await opsService()).recordOps(inputs, context),
    recordId,
    linkSources: async (publication, step, path) => { await linkAcceptedOutputs({ id: step.proposalId!, kind: 'note', sourceIds: publication.sourceIds }, { path }) },
    materializeDecision: materializeResearchDecision,
  }
}

/** Only acceptDecision's workbench branch calls this; collect's public API stays closed. */
export async function acceptResearchCard(ref: ResearchProposalRef, ops: OpContext): Promise<{ path?: string; undo?: () => Promise<boolean> }> {
  const outcome = await acceptResearchStep(ref.scope, ref.publicationId, ref.stepId, ref.publicationRevision, ops, appPublicationDeps())
  if (outcome.status !== 'applied') throw new Error(`RESEARCH_${outcome.status.toUpperCase()}`)
  return { path: outcome.path }
}
