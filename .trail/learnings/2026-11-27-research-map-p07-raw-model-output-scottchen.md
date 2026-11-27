---
title: "research-map P07: raw model output lives in its own research_diagnostics table, and the 16k fallback context window refuses most public research"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-7-p07
cost: { minutes: 32, tokens: 599876 }
touches:
  - src/db/research-map.test.ts
  - src/db/research-map.ts
  - src/app/core/main/research-map/source-scope-dialog.tsx
  - src/lib/research-map/evidence.ts
  - src/lib/research-map/freeze.ts
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - src/app/core/main/research-map/research-runs.tsx
  - src/app/core/main/research-map/research-start.test.tsx
---

## Decided
- `src/db/research-map.ts` has a sixth table, `research_diagnostics`, for rejected model replies. Not store.json: sync modules under src/lib/sync read that file, and raw replies must stay on the device. Export/import never read the table.
- Question expansion (`src/lib/research-map/expansion.ts`) is not a run. It generates its own requestId for the budget: reserveBudget returns the old reservation for a replayed requestId, so reusing the frozen input's id would make a later call free.
- The research page shows the newest run that has an answer, so a cancelled or failed rerun does not replace the previous result (research-runs.tsx defaultShown).

## Tried and ruled out
- Treating the `trash-flows` AC #2 E2E failure as random flakiness: it failed on both branch runs and on both repeats of the base commit.

## Watch out
- With no contextWindow set, resolveModelCapacity falls back to 16,384 tokens; after the output reserve and the public-research worst case only about 3,500 tokens remain for the user's materials.
- UI tests that go through real model settings need a `@tauri-apps/plugin-os` mock and `window`, because getAISettingsByModelId runs the App Store storefront check.
- E2E `tests/e2e/trash-flows.spec.ts` AC #2 failed 2/2 on base c3dedfb5 on 2026-11-27 as well, with the same `.almanac-trash` count (expected 2, got 1): compare with the base before blaming a change.
