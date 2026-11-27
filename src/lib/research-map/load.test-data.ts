// ALMNC-96.3 測試資料：一份可投影的 MOC 與注入用的載入依賴。
import { parseMoc, type ParsedMoc } from '@/lib/moc/parse'
import type { ResearchLoadDeps } from './load'
import { resolveResearchNotes } from './scope'
import type { ResearchWorkspace } from './types'

export const M = 'M-20261127-100000-ABCD'
export const C = 'C-20261127-100000-ABCD'
export const N = 'N-20261127-100000-ABCD'
export const MOC_PATH = '20 領域/測試領域.md'
export const NOTE_PATH = '30 筆記/舊名稱.md'
export const SCOPE = { vaultIdentity: 'custom:/vault' }

export function mocWith(body: string): ParsedMoc {
  return parseMoc(`---\nid: ${M}\nkind: domain\ntitle: 測試領域\n---\n# 測試領域\n${body}`, MOC_PATH)
}

export const MOC = mocWith(`## ③ 章節\n### 測試章節\n<!-- ${C} -->\n- [[${N}]] ── 相關\n`)

export const noteRaw = (id: string, title: string) => `---\nid: ${id}\ntitle: ${title}\ntype: knowledge\n---\n內文\n`

export function loadDeps(over: Partial<ResearchLoadDeps> = {}, moc: ParsedMoc = MOC): ResearchLoadDeps {
  return {
    settingsReady: () => true,
    vaultIndex: () => ({ ready: true, workspace: '/vault', hasNote: () => true }),
    mocs: () => ({ loaded: true, mocs: [moc] }),
    scope: async () => ({ ...SCOPE }),
    inspectRoot: async () => ({ status: 'ok', root: '/vault/' }),
    listWorkspaces: async () => [],
    resolveNotes: (scope, targets) => resolveResearchNotes(scope, targets, {
      workspace: async () => ({ path: '/vault', isCustom: true }),
      inspectRoot: async () => ({ status: 'ok', root: '/vault' }),
      index: async () => ({ ready: true, workspacePath: '/vault', rows: [{ id: N, kind: 'N', path: NOTE_PATH }] }),
      read: async path => path === NOTE_PATH ? noteRaw(N, '舊名稱') : null,
    }),
    now: () => 1000,
    ...over,
  }
}

export function workspace(id: string, over: Partial<ResearchWorkspace> = {}): ResearchWorkspace {
  return {
    id, schemaVersion: 1, scope: { ...SCOPE }, mocId: M, revision: 0, createdAt: 1, updatedAt: 1,
    questions: [], layout: {}, selectedMaterials: [], ...over,
  }
}

export const question = (id: string, parentRef: ResearchWorkspace['questions'][number]['parentRef'], text: string) =>
  ({ id, parentRef, text, origin: 'manual' as const })
