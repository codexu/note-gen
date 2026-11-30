---
title: "Old builds ignore any local version marker, so research data must not live in store.json"
author: Scottchen
date: 2026-11-30
branch: almanac/almnc-102-research-downgrade-guard
cost: { minutes: 45, tokens: 547598 }
touches:
  - src/app/core/main/decide/research-entries.test.tsx
  - src/app/core/main/research-map/research-start.test.tsx
  - src/db/index.ts
  - src/lib/almanac-sync/tables/app-reload.test.ts
  - src/lib/collect/persist.ts
  - src/lib/proposals/research-discussion.test.ts
  - src/lib/proposals/trail.ts
  - src/lib/research-map/proposals.test.ts
  - src/lib/workbench/put-aside.ts
  - src/stores/collect-research.test.ts
---

## Decided
- ALMNC-102: research collect items, research card trail/aside records and `researchQuarantineV1` live in the `note.db` table `device_local_research` (`src/lib/research-map/local-storage.ts`). `store.json` keeps only ordinary data. `initializeAllDatabases` migrates leftovers at boot; the private copy is written before anything is removed from `store.json`.
- Why: pre-research builds upload what they find in `store.json` (legacy settings sync enumerates `store.entries()`, V3 sync reads collectItems/proposalTrail/workbenchAside) and check no local marker first. They query only a fixed list of `note.db` tables, so a new table is invisible to them. Confirmed by running the `423e39df` and `edada600` sources with stubbed store and cloud upload.
- The split reuses the exports of `config/sync-exclusions.ts`; that file gets no new imports.
- `collect/persist.ts`, `proposals/trail.ts` and `workbench/put-aside.ts` load local-storage with a dynamic import, so they gain no static dependency (precaution after c6cf12bd, where one extra module on this chain made `next build --turbopack` panic).

## Tried and ruled out
- A local schema-version marker or downgrade lock: old code never reads it, so it blocks nothing.
- Static imports of local-storage from the three files: dropped before any build finished with them. Whether they would break the build was never established.

## Watch out
- A test that mocks only the plugin store no longer sees research data; also mock `@/db` (`local-storage.test-db.ts`). `research-start.test.tsx` must point `@/db` at the same database as its research tables.
- local-storage memoizes its dynamic imports of `@/db` and plugin-store: concurrent first imports of a mocked module in vitest sometimes returned the real one.
- Never roll back to a build that has research but lacks this fix with the research flag on: it cannot see the moved cards and outbox reconcile marks them `needs_repair` (read from code, not run).
