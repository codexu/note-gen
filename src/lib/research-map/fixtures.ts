import { parseMoc } from '@/lib/moc/parse'

/** Minimal formal MOC generated through its public parser. */
export function researchMocFixture(mocId: string, chapterId: string, noteTarget: string) {
  return parseMoc(`---\nid: ${mocId}\nkind: domain\ntitle: 測試領域\n---\n# 測試領域\n## ③ 章節\n### 測試章節\n<!-- ${chapterId} -->\n- [[${noteTarget}]] ── 相關\n`, '20 領域/測試領域.md')
}
