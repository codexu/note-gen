// Fork（almanac ALMNC-96.8／P08）：outbox 的收集端接到 App 的 collect store。
import { loadQuarantine } from '@/lib/collect/persist'
import {
  findResearchProposal, holdResearchItem, materializeResearchCollectStep, materializeResearchDecision, publishResearchItem, readyCollect,
} from '@/stores/collect'
import type { ResearchCardPort } from './outbox'

export function createCollectCardPort(options: { quarantineScope(): void }): ResearchCardPort {
  return {
    ready: readyCollect,
    publish: publishResearchItem,
    materializeRemoval: materializeResearchCollectStep,
    materializeDecision: materializeResearchDecision,
    hold: holdResearchItem,
    find: findResearchProposal,
    quarantine: () => loadQuarantine(),
    quarantineScope: options.quarantineScope,
  }
}
