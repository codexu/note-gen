---
title: Tauri fs wildcards do not match hidden trash directories on Unix
author: Scottchen
date: 2026-11-29
branch: almanac/fix-100-trash-fs-scope
touches:
  - src-tauri/Cargo.lock
  - src-tauri/Cargo.toml
  - src-tauri/capabilities/default.json
  - src-tauri/tests/trash_fs_scope.rs
  - src/lib/trash/runtime.ts
  - src-tauri/tauri.conf.json
---

## Decided
- Add explicit `**/.almanac-trash` and `**/.almanac-trash/**` allows to `src-tauri/capabilities/default.json` for trash operations. Keep Unix `requireLiteralLeadingDot` enabled, so other hidden directories do not gain blanket fs access.
## Tried and ruled out
- The existing `**` fs scope fails for `.almanac-trash` with the locked tauri-plugin-fs 2.4.0 / Tauri 2.11.6 glob options. `src-tauri/tests/trash_fs_scope.rs` reproduced the failure before the capability change.
## Watch out
- `src/lib/trash/runtime.ts` uses plugin-fs mkdir and rename, both checked by the fs scope. `src-tauri/tauri.conf.json` assetProtocol scope is separate and does not repair plugin-fs. Other hidden paths such as `.data` may share the limitation; verify call paths before broadening access.
