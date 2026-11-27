// Fork（almanac ALMNC-96.4／P04 AC2）：讀出可以當研究材料的筆記內容。只讀；不呼叫模型或搜尋。
import { splitFrontmatter } from '@/lib/markdown/frontmatter-split'
import { contentVersion } from '@/lib/ops/version'
import { resolveResearchNotes, type ResearchNoteSnapshot } from './scope'
import type { ResearchScope } from './types'

export interface MaterialCandidate {
  ref: `n:${string}`
  noteId: string
  title: string
  versionHash: string
  /** 勾選後會原封不動傳送的內文：標題＋筆記本文，不含 frontmatter。 */
  content: string
}

export interface MaterialSourceDeps {
  resolveNotes: (scope: ResearchScope, noteIds: readonly string[]) => Promise<ResearchNoteSnapshot>
  read: (path: string) => Promise<string | null>
}

export const defaultMaterialSourceDeps: MaterialSourceDeps = {
  resolveNotes: (scope, noteIds) => resolveResearchNotes(scope, noteIds),
  read: async path => (await import('@/lib/daily/note-io')).readNote(path),
}

/** 定位不到、或讀到的版本和解析時不同的筆記放進 unavailable，不能被勾選。 */
export async function loadMaterialCandidates(
  scope: ResearchScope, noteIds: readonly string[], deps: MaterialSourceDeps = defaultMaterialSourceDeps,
): Promise<{ candidates: MaterialCandidate[], unavailable: string[] }> {
  const snapshot = await deps.resolveNotes(scope, noteIds)
  const candidates: MaterialCandidate[] = []
  const unavailable: string[] = []
  for (const noteId of noteIds) {
    const note = snapshot.get(noteId)
    const raw = note ? await deps.read(note.path) : null
    if (!note || raw === null || contentVersion(raw) !== note.contentHash) {
      unavailable.push(noteId)
      continue
    }
    candidates.push({
      ref: `n:${noteId}`, noteId, title: note.title, versionHash: note.contentHash,
      content: `${note.title}\n\n${splitFrontmatter(raw).body.trim()}`,
    })
  }
  return { candidates, unavailable }
}
