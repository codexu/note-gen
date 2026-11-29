---
title: "Merging dev into a fork branch: resolve messages/*.json by key-level three-way merge, because tsc, build and Vitest stay green when whole namespaces of keys are missing"
author: Scottchen
date: 2026-11-29
branch: almanac/vam-96-catchup-dev-0-40
cost: { minutes: 29, tokens: 232409 }
touches:
  - ".github/workflows/e2e.yml"
  - README.md
  - README.zh-CN.md
  - README.zh-TW.md
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - package.json
  - scripts/tauri-dev.mjs
  - scripts/tauri-dev.spec.mjs
---

## Decided
- Catching ALMNC-96 up with dev e7576e39 (0.40.0): regenerate messages/en.json, zh.json and zh-TW.json from the parsed JSON (merge-base, ours, theirs, per leaf key). No key had been changed differently on both sides, so the git text conflicts had exactly one correct answer.
- zh-TW also drops keys that dev removed from en but left in zh-TW (old article.emptyState.onboarding.* and settings.sync.selfHosted.connectedToast, none referenced in src). src/lib/research-map/messages.test.ts only tolerates the older settings.memories.tabs gap.

## Tried and ruled out
- Resolving the text conflicts by hand and then adding "missing" keys until checks passed: it dropped 202 keys that dev had added (editorImage.*, recording.playback.*, wiki.folder.*, record.mark.detail.*, settings.sync.selfHosted.*), lost dev's copy edits in en and zh, and replaced existing dev translations with new wording. tsc, the Turbopack build and the full Vitest run all passed with that result.

## Watch out
- After any merge, verify each leaf key against the three-way expectation, and compare the staged tree with `git merge-tree --write-tree <ours> <theirs>`: files that differ from it are the only hand resolutions that need review.
- record.chat.control.showMore/showLess and most common.* keys used in src are missing in both parents, so they are older than this merge.
