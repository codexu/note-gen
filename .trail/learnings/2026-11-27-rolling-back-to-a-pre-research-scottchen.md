---
title: Rolling back to a pre-research build with V3 sync on would upload research cards that are local-only in the new build
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-10-p10
cost: { minutes: 7, tokens: 139585 }
touches:
  - src/config/sync-exclusions.ts
  - src/lib/almanac-sync/tables/proposals.ts
  - src/lib/research-map/device-local.ts
  - src/lib/sync/settings-snapshot.ts
  - src/stores/collect.ts
  - src/stores/research-device-local.test.ts
  - src/app/mobile/setting/pages/sync/page.test.tsx
  - src/lib/almanac-sync/tables/app.ts
  - src/lib/almanac-sync/tables/proposals-research.engine.test.ts
  - src/lib/research-map/decision-state.test.ts
---

## Decided
- The rollback guide (ALMNC-96.10, m2-uat/README.md) says to turn sync off BEFORE swapping back to a build without the research feature.

## Tried and ruled out
- "Discard all pending research cards first" is not enough: discarded cards stay in store.json `collectItems` with status 'no', and the older build only drops decided items once they are older than DECIDED_KEEP_MS (3 days, src/lib/collect/persist.ts).

## Watch out
- Local-only is enforced by the NEW build's src/config/sync-exclusions.ts (isResearchCollectItem / isResearchTrailEntry / isResearchCardKey). dev 423e39df has V3 sync (src/lib/almanac-sync/tables/proposals.ts) with no such filter, so it would send research proposal titles and bodies.
- Older serializeItems also strips the research mark, so a pending research card becomes a normal "new note" proposal.
- Source-reading conclusion; not exercised with two devices.
