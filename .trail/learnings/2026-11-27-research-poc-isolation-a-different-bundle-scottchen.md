---
title: "Research PoC isolation: a different bundle id does not isolate fixed ports, and native checks need more than login items"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-4-poc
cost: { minutes: 16, tokens: 286634 }
touches:
  - messages/en.json
  - messages/zh-TW.json
  - messages/zh.json
  - src-tauri/Cargo.lock
  - src-tauri/Cargo.toml
  - src-tauri/src/main.rs
  - src/app/core/setting/general/system-behavior-settings.tsx
  - src/stores/setting.ts
  - src/stores/shortcut.ts
  - scripts/research-map-poc.mjs
---

## Decided
- PoC mode is decided only from the real bundle identifier (src-tauri/src/research_poc.rs, src/lib/research-map/poc-isolation.ts). No cfg or feature flag, so `--config` and runtime behaviour cannot drift apart.
- The startup guard alone is not enough for a fresh PoC (no stored workspace yet), so setWorkspacePath also asks Rust before switching.
- To test the refusal natively, run the built binary with HOME pointing at a fake home: `dirs` and Tauri both follow HOME, so no real AppData is involved.

## Tried and ruled out
- Checking only the macOS login items list for autostart: tauri-plugin-autostart defaults to a LaunchAgent, so compare ~/Library/LaunchAgents too.

## Watch out
- web_clipper::start_server is enabled by default and binds the fixed port 37421 whatever the identifier, so the PoC skips it through research_poc::start_web_clipper in app_setup.rs. Check any new fixed-port or OS-wide service the same way. With the server skipped, set_web_clipper_enabled in the PoC returns "NoteGen is starting" because the state never gets an AppHandle.
- The PoC and the installed app both run a binary named note-gen. Never pkill by name; match the bundle path.
- After `cargo test`, `node scripts/research-map-poc.mjs --debug` compiles quickly because it reuses the debug dependencies.
