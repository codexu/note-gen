---
title: "macOS 27.2 release builds need sqlx-macros unstripped, and id_index keeps rows for notes deleted outside the app"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-4-poc
cost: { minutes: 59, tokens: 473513 }
touches:
  - src/lib/research-map/scope.test.ts
  - src/lib/research-map/scope.ts
  - scripts/research-map-poc.mjs
  - src/lib/research-map/poc-isolation.test.ts
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - src-tauri/src/research_poc.rs
  - src/app/core/main/research-map/research-editing.test.tsx
  - src/app/core/main/research-map/research-map-page.test.tsx
---

## Decided
- `scripts/research-map-poc.mjs` (`pocTauriBuildArgs`) passes `--config profile.release.package.sqlx-macros.strip="none"` to cargo for release PoC builds only. With Rust 1.88 on macOS 27.2, `strip = "symbols"` leaves the `sqlx-macros` proc-macro dylib unloadable (`mis-aligned LINKEDIT string pool`). The app binary is still stripped. Cargo.toml and the production build config are unchanged, so a clean production release build on this machine is expected to fail the same way.
- `src/lib/research-map/scope.ts` (`withoutStaleNamesakes`): `id_index` only ever gains rows, so a note deleted outside the app keeps its last path. When an index name has more than one row, the files are read and rows whose file is missing or has another frontmatter id are dropped before the name is judged ambiguous. Unit fixtures did not show this; only the native run did.

## Tried and ruled out
- `CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP` and `profile.release.build-override.strip` did not take effect: rustc still received `-C strip=symbols`. Only the package-level override worked.
- A test vault that lists notes as `[[N-id]]` in the MOC: the research map resolves it, but the domain page and membership reconciliation do not. Use `[[note title]]`.

## Watch out
- A background build can report exit 0 when the wrapper command succeeds and the build failed. Read the build log.
- The installed app and the PoC both name their binary `note-gen`. Target the PoC by bundle path or identifier, never by process name.
