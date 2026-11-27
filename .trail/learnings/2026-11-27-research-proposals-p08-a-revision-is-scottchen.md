---
title: "research proposals (P08): a revision is a new publication, research-namespaced collect items must be whole research cards, and the commit guard lives in SQL"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-8-p08
cost: { minutes: 59, tokens: 1012762 }
touches:
  - src/lib/collect/persist.test.ts
  - src/lib/research-map/proposal-adapter.test.ts
  - src/lib/research-map/proposal-runtime.ts
  - src/lib/research-map/runtime.ts
  - src/lib/today-v3/layout.test.ts
  - src/lib/today-v3/layout.ts
  - src/app/core/main/threads/thread-cards.tsx
  - src/lib/research-map/open-workbench.ts
  - src/lib/research-map/outbox.ts
  - src/lib/research-map/proposal-adapter.ts
---

## Decided
- `src/lib/research-map/proposals.ts`: discussing a research card makes a NEW publication (same step id, revision + 1, its own `research:<pub>:<step>:r<n>` item). The old step becomes `superseded` only after the new card is durably saved; a revision never edits the old journal step.
- Anything with a research mark (metadata, review, or a `research:` item/proposal id) must be a complete, self-consistent card or `src/lib/collect/persist.ts` quarantines the whole item into `researchQuarantineV1`. Old tests that faked research cards with plain proposals under that namespace had to become real cards.
- `repository.commitPublication` is the only path for new proposals: SQL requires a ready/insufficient run and the same workspace revision that was just checked (P02 tests that inserted publications on running runs were updated).
- In P08 research cards cannot be accepted or dropped anywhere (reject/restore are journal transitions that belong to P09); `collect` public methods, `acceptDecision` and `acceptProposal` all refuse them.
- `src/lib/research-map/outbox.ts` runs submit and reconcile under one per-vault lock. A submitted card that disappeared is never recreated; it gets `needs_repair`, and such steps no longer block handing the run to the commander again.

## Tried and ruled out
- Gating the research scope watcher on `isTauri()` from `@tauri-apps/api/core`: the E2E Tauri mock only sets `__TAURI_INTERNALS__`, so cards never appeared there. `proposal-runtime.ts` compares `getCurrentWindow().label` after `isResearchMapAvailableNow()`. P06 `startResearchRecovery` still uses `isTauri()`, so it is a no-op under the E2E mock.

## Watch out
- `serializeItems` still does not write `related`, `journalTag` or `rationale` (older gaps, left as they are); `persist.test.ts` records the `related` behaviour.
- vitest: `Promise.all` of dynamic imports over modules that import each other (collect store plus decide actions) hangs until the test times out; import them one by one.
- A throwaway E2E spec must wait for the daily note to auto-open before opening the workbench, or the overlay closes and the card looks missing.
