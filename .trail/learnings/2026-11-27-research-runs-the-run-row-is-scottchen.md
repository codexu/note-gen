---
title: "research runs: the run row is the authority; claim/commit guards live in SQL, and e2e in a worktree needs a cloned (not symlinked) node_modules"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-6-p06
cost: { minutes: 50, tokens: 588145 }
touches:
  - src/lib/agent-tasks/research-boundary.test.ts
  - src/lib/research-map/task-runner.ts
  - src/db/research-map.lifecycle.test.ts
  - src/db/research-map.ts
  - src/lib/agent-tasks/index.ts
  - src/lib/agent-tasks/research-index.test.ts
  - src/lib/research-map/errors.ts
  - src/lib/research-map/repository.ts
  - src/lib/research-map/task-runner.test.ts
  - messages/en.json
---

## Decided
- `src/lib/research-map/coordinator.ts` / `task-runner.ts`: only winning the queued→running revision CAS allows any external call. A successful budget reservation does not: `reserveBudget` silently returns the old reservation for a replayed requestId, so `claimRun` also refuses already-charged request ids.
- Results and evidence go through `repository.commitRun`. `saveEvidence` checks none of the run, question or material state.
- Staleness (PM decision) is question text + material selection only (`selectionHash` on the frozen input), never the workspace revision: layout edits must not stale a run. `inputHash` covers the sent full text, which the draft does not store, so it cannot be recomputed from the draft. SQL cannot compare these either, so `claimRun`/`commitRun` validate in JS and CAS on the revision just read, retrying when only the layout moved.
- Startup re-check of imported drafts (`src/lib/research-map/import-verification.ts`) locates files in the scanned vault index, not `useMocStore`: that cache is filled only in V3 and is marked loaded even when the rebuild fails, which would freeze every imported draft. Freezing has no undo, so it waits for a ready index of the current vault and re-checks the vault after reading.
- An imported draft's baseline gets one definite comparison, then never again (PM decision: "every start" froze drafts after normal editing, and "first start after import" still left that window). A matching import sets `importOrigin.verifiedAt` on creation, a confirmed mismatch freezes it, and only an undeterminable import is left to the first startup that can decide. "Missing" is definite only when the scanned, non-empty index of the current vault has no file with that id; resolver or MOC-cache gaps are not.
- `verifiedAt` is deliberately left out of the zod bundle schema (export strips it, every import re-verifies), so `validateImportedBundle` strips it too and `importBundle` has to re-attach it. Afterwards SQL owns it: set without a revision bump, preserved by ordinary saves, not writable by them.
- `reconcileResearchRuns` can only ever interrupt once per process, main window only; calling it after a vault switch is a no-op on purpose.
- The task row turns running before the run is claimed and does not change again, so the research page polls runs while any is active.

## Tried and ruled out
- Refreshing the run list only on task status changes left the UI stuck on "queued".
- `pnpm test:e2e` with `node_modules` symlinked from another worktree: Turbopack fails with "Next.js package not found". An APFS clone (`cp -cR <other>/node_modules node_modules`) plus `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` works without installing.

## Watch out
- Under load, e2e canvas flows (v3-flows 91/133) and the listed trash-flows / project-archive cases also fail on the base commit; compare A/B before blaming a change.
- `PUBLIC_WEB_RESEARCH_ENABLED` in `src/lib/research-map/runtime.ts` stays false until the redirect fix is checked in the desktop app.
