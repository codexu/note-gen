---
title: "Research UAT setup empties store.json collectItems, so pending cards from an earlier run vanish from the workbench"
author: Scottchen
date: 2026-11-29
branch: almanac/vam-96-10-p10
cost: { minutes: 6, tokens: 76383 }
touches:
  - src-tauri/Cargo.lock
  - src-tauri/Cargo.toml
  - src-tauri/capabilities/default.json
  - src-tauri/tests/trash_fs_scope.rs
  - tests/research-map-uat.ts
---

## Watch out
- tests/research-map-uat.ts uatStore() sets collectItems: [] (and restore puts the pre-UAT store.json back), while the research journal in note.db keeps its pending steps. On a second native run the old review cards are gone. This is the harness, not a product bug.
- To re-test undo of an earlier run's write, use the activity log: it works from ops + the journal and needs no card.

## Decided
- For a follow-up native run, write the mock config with uatStore() without calling prepare, so the test vaults (and the files to re-test) are not recreated.
