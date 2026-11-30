---
title: OpenUI 1.2 can load a CDN script in development even without observability-cloud
author: Scottchen
date: 2026-11-30
branch: almanac/almnc-108-openui-live-pages
touches:
  - pnpm-workspace.yaml
  - package.json
  - src/lib/live-pages/openui-local.ts
---

## Decided
Block @openuidev/lang-core postinstall through package.json (pnpm 9) and pnpm-workspace.yaml (pnpm 12). Set the pinned OpenUI 1.2.0 openui.devtools.autoMount guard in the local SDK facade before any OpenUI module evaluates. Consumers of live-pages/library, preview and program inherit it.

## Tried and ruled out
Leaving out observability-cloud alone is insufficient. lang-core's postinstall sends installation telemetry, and react-lang's development bootstrap mounts Devtools, which imports an executable browser bundle from jsDelivr. pnpm 9 and 12 disagree on the patchedDependencies lockfile hash, so a package patch would break one frozen install. A side-effect import can be flattened by esbuild, letting the static SDK import evaluate first. Keep the dynamic import after the guard.

## Watch out
Reinspect the published package on upgrade. In 1.2.0 runtime telemetry is Node-only and opt-in, while install telemetry and the development bootstrap each have a separate trigger.
