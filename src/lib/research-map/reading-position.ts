// 領域頁的閱讀位置（ALMNC-96.3）。記下入口以上各層捲到哪裡；回來時同一棵元件樹重新長出來，照層數還原。
export type ReadingPosition = Array<[depth: number, scrollTop: number]>

function ancestors(node: Element): Element[] {
  const chain: Element[] = []
  for (let current = node.parentElement; current; current = current.parentElement) chain.push(current)
  return chain
}

export function captureReadingPosition(node: Element): ReadingPosition {
  return ancestors(node).flatMap((element, depth) => element.scrollTop > 0 ? [[depth, element.scrollTop] as [number, number]] : [])
}

export function restoreReadingPosition(node: Element, position: ReadingPosition): void {
  const chain = ancestors(node)
  for (const [depth, scrollTop] of position) {
    const element = chain[depth]
    if (element) element.scrollTop = scrollTop
  }
}
