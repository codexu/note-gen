---
title: "E2E trash-flows AC #1d (canvas restore) and project-archive line 64 are flaky on the pre-P03 base too; compare repeat counts before blaming a change"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-3-p03
cost: { minutes: 40, tokens: 375845 }
touches:
  - src/app/core/main/research-map/research-map-page.test.tsx
  - tests/e2e/tauri-mock.ts
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - src/app/core/main/research-map/research-map-entry.test.tsx
  - src/app/core/main/research-map/research-map-page.tsx
  - src/app/core/main/research-map/research-outline.tsx
  - src/app/core/main/research-map/research-problems.tsx
  - src/lib/research-map/open.test.ts
---

## Decided
- Measured on base ca13df26 (pm/ALMNC-96) with `pnpm exec playwright test <spec> -g <name> --repeat-each=N`:
  `tests/e2e/trash-flows.spec.ts` AC #1d failed 3/10 on base and 3/20 with the research-map change, same symptom
  (lines 220-222, canvas button "element was detached from the DOM, retrying" until timeout).
  `tests/e2e/project-archive.spec.ts` line 64 `toBeHidden()` failed 1/30 on base, 0/30 and 1/15 with the change.
- A single full `pnpm test:e2e` can therefore go red once or twice without any regression; a rerun passed 16/16.

## Tried and ruled out
- Judging from 5 repeats: base went 5/5 while the branch went 1/5, which looked like a clear regression.
  Bisect then showed failure at a commit whose new files the app did not even import, and more repeats on base failed too.

## Watch out
- Use at least 10-20 repeats on both sides before concluding; the root cause of the detach loop was not investigated.
