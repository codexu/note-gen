---
title: "Importing @xyflow/react/dist/style.css again widens the daily-note auto-open race and breaks canvas E2E flows"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-4-poc
cost: { minutes: 46, tokens: 55273 }
touches:
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - src/app/core/main/research-map/research-editing.test.tsx
  - src/app/core/main/research-map/research-map-entry.test.tsx
  - src/app/core/main/research-map/research-map-page.test.tsx
  - src/app/core/main/research-map/research-map-page.tsx
  - src/app/core/main/research-map/research-outline.tsx
  - src/app/core/main/research-map/research-toolbar.tsx
  - src/lib/research-map/layout.test.ts
---

## Decided
- app/globals.css already imports the React Flow stylesheet; research-map/research-graph-canvas.tsx must not import it again.
- Measured the race directly instead of counting E2E failures: time from the sidebar button being enabled to the daily note toolbar appearing. It is bimodal (about 10-80 ms or about 450 ms). Slow runs, n=60 per side: base 8%, with the duplicate import 45%, import removed 8%. Why Turbopack behaves this way was not investigated.
- With the import, v3-flows.spec.ts:107 and :133 failed 12/92 against 1/92 on the base. After removing it, 1/40.

## Tried and ruled out
- Heavier first load: time to ready and the number of loaded JS files were the same.
- Blaming machine load or a stale .next cache: a fresh worktree with the change still failed.

## Watch out
- DailyNoteAutoOpen runs after fileTreeInitialized, so it can cover an overlay or canvas the user opened early. That race exists on the base too.
- tests/e2e/trash-flows.spec.ts AC #2 (line 318) fails about half the time under --repeat-each=6 on base ef4c0619.
- React Flow applies fitView on a later render: wait before measuring node positions in a browser check, and do not use fit-all as the first view (card text gets unreadable in a 370 px pane).
