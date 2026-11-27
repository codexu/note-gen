---
title: "E2E project-archive line 87 is flaky on the base too: the note gains an id line (2 of 60 runs before the editing slice)"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-4-poc
cost: { minutes: 41, tokens: 412642 }
touches:
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - src/app/core/main/research-map/research-map-entry.test.tsx
  - src/app/core/main/research-map/research-map-page.tsx
  - src/app/core/main/research-map/research-outline.tsx
  - src/app/core/setting/record/web-clipper-settings.tsx
  - src/lib/research-map/errors.ts
  - src/lib/research-map/load.ts
  - src/lib/research-map/portable.ts
---

## Decided
- Measured with `pnpm exec playwright test tests/e2e/project-archive.spec.ts:87 --repeat-each=N`.
  Base 9a1256dc: 0/20 then 2/40. With the research-map editing change: 1/20 then 2/40. Same symptom: after unarchive the file has an extra `id: N-...` frontmatter line, so `toBe(note)` at line 113 fails.

## Tried and ruled out
- Judging from 20 repeats: base was 0/20 and the change 1/20, which looked like a regression until both ran 40 more.

## Watch out
- Run the base in a temporary `git worktree add --detach` with its own `pnpm install --frozen-lockfile --prefer-offline`; both use port 3456, so run them one after the other.
