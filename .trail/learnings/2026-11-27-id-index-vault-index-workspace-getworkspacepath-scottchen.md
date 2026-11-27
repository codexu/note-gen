---
title: id_index 與 vault-index 的 workspace 是絕對根，不能拿 getWorkspacePath().path 比對
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-1-p01
cost: { minutes: 5, tokens: 189225 }
touches:
  - src/lib/research-map/model.test.ts
  - src/lib/research-map/model.ts
  - src/lib/research-map/projection.test.ts
  - src/lib/research-map/projection.ts
  - src/lib/research-map/scope.test.ts
  - src/lib/research-map/scope.ts
  - src/lib/research-map/types.ts
  - src/lib/research-map/root.ts
  - src/lib/vault-index/service.ts
---

## Decided
- `src/lib/research-map/scope.ts` 拿 `useVaultIndexStore.workspace` 跟 `getWorkspaceAbsolutePath()` 比。預設工作區的 `getWorkspacePath().path` 是字串 `'article'`，但 `src/lib/vault-index/service.ts` 的 `startVaultIndex` 存的是 `AppData/article` 絕對路徑。
- MOC 標題連結以 id_index 全部 N 列的檔名／路徑對照（N 列沒有 frontmatter title 欄）；同名超過一筆就不解析。
## Tried and ruled out
- 只在呼叫端允許的列之間判斷同名：未列入的同名筆記會讓允許的那一則冒認。
- 把 frontmatter title 當連結目標：會蓋過另一則筆記的檔名。
## Watch out
- vitest 的 `timeout` 中斷不了同步無限迴圈；`src/lib/research-map/model.test.ts` 用 `node:vm` 的 `runInNewContext(..., { timeout })` 讓卡住的實作變紅燈而不是掛死。
