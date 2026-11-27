---
title: research op undo has three entry paths that each need the research-unavailable guard (ALMNC-96.9)
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-9-fix-undo
cost: { minutes: 6, tokens: 172701 }
touches:
  - src/app/core/main/decide/research-publication-ui.test.tsx
  - src/lib/ops/research-undo.test.ts
  - src/lib/ops/runtime.ts
  - src/lib/research-map/publication-runtime.ts
  - src/app/core/setting/agents/agent-memory-settings-research-undo.test.tsx
  - src/lib/research-map/publication-runtime-undo.test.ts
  - src/app/core/main/decide/collect-load-notice.tsx
  - src/app/core/main/decide/research-entries.test.tsx
---

## Decided
- A research publication op never falls back to generic undo, forced or not. When the research handler is unavailable (feature off or boot reconciliation not done) the whole set is refused with `ResearchUndoUnavailable`: generic undo would restore the file while the journal stays `applied`, and reconciliation only revisits unfinished steps, so it never repairs that.
- Guard all three paths: `undoResearchAware` and the per-record loop of `undoRecords` in `src/lib/ops/runtime.ts` (records from different batches would otherwise be partly undone before the research one is refused), and the immediate-undo closure of `acceptResearchCard` in `src/lib/research-map/publication-runtime.ts` (it skips `lib/ops`, and `assertScope` alone reports SCOPE_MISMATCH, which the UI words as a vault switch).

## Watch out
- Playwright uses `reuseExistingServer` on port 3456: if another worktree's `next dev` holds it, E2E silently tests that worktree. Check with lsof and use a temporary config on another port.
- A UI test that ends when an alert disappears can leave the click handler running; under load its `finally` setState then lands after jsdom teardown and full vitest exits 1 with every test passing (fixed in `collect-load-notice.tsx` with a mounted ref, and `research-entries.test.tsx` now waits for the retry). React 19 no longer warns on setState after unmount: reproduce by unmounting, `vi.stubGlobal('window', undefined)`, then resolving the pending promise (`collect-load-notice.test.tsx`).
