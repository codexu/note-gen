---
title: "research publication (P09): MOC app writes must be reconciled in-session, and collect card retention is shorter than the undo window"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-9-p09
cost: { minutes: 45, tokens: 714993 }
touches:
  - src/lib/research-map/recovery-publication.test.ts
  - src/lib/research-map/decision-state.test.ts
  - src/lib/research-map/decision-state.ts
  - src/lib/research-map/recovery-publication.ts
  - src/lib/collect/persist.test.ts
  - src/lib/collect/persist.ts
  - src/lib/decide/actions-research.test.ts
  - src/lib/research-map/proposals.test.ts
  - src/lib/research-map/proposals.ts
  - src/lib/daily/note-io.ts
---

## Decided
- `src/lib/research-map/publication-runtime.ts`: after a research MOC write or undo, call `runMocReconcile()` before `runMocRebuild({ extraNotes })` (same order as `ops/runtime` afterChange). App-write events from `lib/moc/app-writes.ts` live only in memory; if nothing consumes them before a restart, the boot compare records the App's own line as a manual edit by Scott (extra `actor=scott` op plus a Scott pin).
- Overwrites that may hit a MOC pass `writeNote(path, content, { previous })`; without it `noteAppWrite` gets `before: undefined`, which swallows unreconciled external edits.
- Collect drops decided cards after 3 days (`DECIDED_KEEP_MS`), while research undo lasts `UNDO_WINDOW_MS` (30 days). A missing card for an applied/rejected/undone step is normal; flagging it `card-missing` locks undo.
- Boot reconciliation must leave `applied` steps alone when the file changed later: MOC rebuild itself rewrites note `domains` right after membership is accepted.
- Activity-log undo of research ops goes through `undoResearchStep` (`ops/runtime` undoOp/undoBatch), never the generic force path.

## Tried and ruled out
- `commitNoteWrites` inside `withResearchEditorMutation`: it opens another editor path write transaction on the same path; the article store gate cannot nest.

## Watch out
- The E2E Tauri mock has a no-op `fs.watch`, so the vault index never sees new files during a session; pass new notes as `extraNotes`. `tests/e2e/research-publication.spec.ts` must wait for the daily note to open before leaving the editor.
- Unit tests with fake `PublicationDeps` did not catch: accepting a membership card spawning a "MOC into itself" proposal, or either MOC wiring bug. Run the publication E2E when touching publication-runtime.
