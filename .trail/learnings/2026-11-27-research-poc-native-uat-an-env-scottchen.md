---
title: "research PoC native UAT: an env proxy cannot confine the app (plugin market uses no_proxy), and downgrading with pending research cards turns them into generic proposals"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-10-p10
cost: { minutes: 38, tokens: 599216 }
touches:
  - tests/research-map-uat.ts
  - tests/e2e/research-map.spec.ts
  - src/lib/research-map/messages.test.ts
  - tests/e2e/tauri-mock.ts
  - tests/research-map-fixture.ts
  - src/app/core/main/decide/collect-load-notice.test.tsx
  - src/app/core/main/decide/collect-load-notice.tsx
  - src/app/core/main/decide/research-entries.test.tsx
  - src/lib/research-map/proposal-runtime-window.test.ts
  - src/lib/research-map/proposal-runtime.ts
---

## Decided
- To keep the research PoC offline apart from a local mock, run the bundle binary under `sandbox-exec` with `(deny network-outbound (remote ip))` + `(allow network-outbound (remote ip "localhost:*"))`, and also set HTTP(S)_PROXY to the mock so honest clients are logged. `open --env` plus a proxy alone is not enough.
- UAT setup and restore live in `tests/research-map-uat.ts`; every write goes through `tests/research-map-fixture.ts` (real HOME, production AppData/vaults and their aliases refused).
- Rollback to a pre-VAM build: reject all pending research cards first. At f613a363 `parseItems` keeps them but `serializeItems` drops `research`/`researchReview`, so the old app would offer them as ordinary note proposals and accept them without the journal.

## Watch out
- On every launch the app calls analytics.notegen.top (aptabase, `analytics.rs`) and download.notegen.top; the plugin clients in `src-tauri/src/plugins.rs` use `.no_proxy()` and connect directly (upstream behaviour, not research-map).
- Native AX automation and `screencapture` do not work while the screen is locked: the window is blank and the AX walk only returns AXApplication. Check CGSSessionScreenIsLocked first.
- `vite-node` is only at `node_modules/.pnpm/node_modules/.bin/vite-node`.
