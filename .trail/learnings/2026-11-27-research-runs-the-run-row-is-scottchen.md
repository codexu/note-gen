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
- Results and evidence go through `repository.commitRun` (status running + frozen inputHash + workspace revision in the same UPDATE). `saveEvidence` checks none of these.
- Staleness is strict workspace revision (same rule as P04 "any edit drops the frozen input"), so even a layout/collapse edit during a run marks it stale. Chosen to follow the ticket literally; relax only in `isResearchInputCurrent` if the PM decides.
- `reconcileResearchRuns` can only ever interrupt once per process, main window only; calling it after a vault switch is a no-op on purpose.
- The task row turns running before the run is claimed and does not change again, so the research page polls runs while any is active.

## Tried and ruled out
- Refreshing the run list only on task status changes left the UI stuck on "queued".
- `pnpm test:e2e` with `node_modules` symlinked from another worktree: Turbopack fails with "Next.js package not found". An APFS clone (`cp -cR <other>/node_modules node_modules`) plus `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` works without installing.

## Watch out
- Under load, e2e canvas flows (v3-flows 91/133) and the listed trash-flows / project-archive cases also fail on the base commit; compare A/B before blaming a change.
- `PUBLIC_WEB_RESEARCH_ENABLED` in `src/lib/research-map/runtime.ts` stays false until the redirect fix is checked in the desktop app.
