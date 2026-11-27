---
title: "research-map: imported runs and publications are inert at the SQL layer, not just by their status"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-2-p02
cost: { minutes: 15, tokens: 303803 }
touches:
  - src/db/research-map.test.ts
  - src/db/research-map.ts
  - src/lib/research-map/errors.ts
  - src/lib/research-map/portable.test.ts
  - src/lib/research-map/portable.ts
  - src/lib/research-map/repository.ts
  - src/lib/research-map/types.ts
  - src/lib/research-map/without.ts
  - src/db/research-map.test-data.ts
  - src/db/research-map.test-db.ts
---

## Decided
- `src/lib/research-map/portable.ts` gives every import new ids and, even for the same `vaultIdentity` (the default vault is `default:article` on every machine), keeps publications as read-only history: undecided steps become `superseded` with `importedStatus`, and collect ids, receipts and opIds are dropped so a reconcile cannot touch the source vault's live cards.
- Read-only is enforced in `src/db/research-map.ts`: `research_runs.imported` (a column, so the shared `ResearchRun` shape is unchanged) and `$.historical` on publications. Starting new research on an imported draft uses a new run.
- A baseline mismatch freezes the draft (`conflict`): no workspace save, new run or new publication; there is no unfreeze. Re-export keeps the original baseline for mismatched ids so a round trip cannot launder it.
- Bundle shape is a zod schema; `ResearchFormatCoverage` makes `tsc` fail when a type gains a field the schema lacks (zod strips unknown keys, so it would otherwise be silent data loss).

## Tried and ruled out
- Coverage check returning `never` for a missing key: `never` satisfies `extends true`, so it has to return `false`.

## Watch out
- `next lint` here rejects unused rest-destructure discards, even with a `_` prefix; use `without()` from `src/lib/research-map/without.ts`.
- `assertScope(scope, owner = scope)` silently passed data with no scope, because an `undefined` argument takes the default.
