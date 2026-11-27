// Fork（almanac ALMNC-96.4／P04 AC2）：凍結研究輸入。純函式，不呼叫任何模型或搜尋。
// 原則：材料的 excerpt 就是「實際會傳送的內文」（全文或使用者確認過的節錄），列出什麼就送什麼；
// 超過上限直接拒絕，由使用者縮小範圍或確認節錄，這裡永遠不截斷。
import { hashText } from '@/lib/ops/version'
import { ResearchError } from './errors'
import type { FrozenResearchInput, ResearchWorkspace, SelectedMaterial } from './types'

/**
 * 一次研究輸入（問題＋全部材料，含標頭）的字數上限。
 * 暫定值：設計稿只要求「超過時縮小或接受列明的節錄」，沒有給數字；接模型（P05）前需依實際模型上下文確認。
 */
export const RESEARCH_INPUT_CHAR_LIMIT = 24_000

/** 以字元（Unicode code point）計，代理對算一個字。 */
export const countCharacters = (text: string) => Array.from(text).length

/** 開頭節錄，並在內文裡寫明範圍，讓使用者和模型都看得出這不是全文。 */
export function excerptOf(content: string, characters: number): string {
  const all = Array.from(content)
  return `${all.slice(0, characters).join('')}\n〔節錄：以上是前 ${characters} 字，原文共 ${all.length} 字〕`
}

/**
 * 凍結內容（frozenText，也就是要傳送的那份）不傳 headingOf：材料標頭用穩定的 ref，回答才追得回是哪一則。
 * 只有畫面預覽傳 headingOf 把標頭換成筆記名稱，使用者不會看到內部編號。
 */
export function composeFrozenText(
  question: string, materials: readonly SelectedMaterial[],
  headingOf: (material: SelectedMaterial, index: number) => string = material => material.ref,
): string {
  return [
    `## 研究問題\n${question}`,
    ...materials.map((material, index) => `## 材料 ${headingOf(material, index)}\n${material.excerpt ?? ''}`),
  ].join('\n\n')
}

/** 凍結目前版本工作稿裡的一個問題與列出的材料。mode／intent 是預設值，執行端可改（不影響 inputHash）。 */
export function freezeResearchInput(workspace: ResearchWorkspace, nodeId: string, scope: SelectedMaterial[]): FrozenResearchInput {
  if (workspace.conflict) throw new ResearchError('WORKSPACE_FROZEN')
  const question = workspace.questions.find(item => item.id === nodeId)?.text
  const refs = new Set(scope.map(material => material.ref))
  if (question === undefined || refs.size !== scope.length || scope.some(material => !material.excerpt)) {
    throw new ResearchError('INVALID_VALUE')
  }
  const materials = scope.map(({ ref, kind, versionHash, excerpt }) => ({ ref, kind, versionHash, excerpt }))
  const frozenText = composeFrozenText(question, materials)
  if (countCharacters(frozenText) > RESEARCH_INPUT_CHAR_LIMIT) throw new ResearchError('INPUT_TOO_LARGE')
  return {
    runId: crypto.randomUUID(), requestId: crypto.randomUUID(), workspaceId: workspace.id, scope: { ...workspace.scope },
    nodeId, inputRevision: workspace.revision, mode: 'selected', intent: 'research', question, materials, frozenText,
    inputHash: hashText(JSON.stringify([workspace.id, workspace.scope.vaultIdentity, nodeId, workspace.revision, materials, frozenText])),
  }
}
