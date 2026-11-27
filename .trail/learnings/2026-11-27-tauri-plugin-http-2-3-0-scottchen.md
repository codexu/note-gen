---
title: "tauri-plugin-http 2.3.0 ignores fetch redirect:'manual'; only maxRedirections:0 stops native auto-follow"
author: Scottchen
date: 2026-11-27
branch: almanac/vam-96-5-p05
cost: { minutes: 1, tokens: 5002 }
touches:
  - src/lib/web-capture/service.ts
  - src/lib/web-capture/images.ts
  - src/lib/research-map/source-adapter.ts
  - src/lib/research-map/source-adapter.guard.test.ts
---

## Decided
- Any plugin-http call that must inspect redirects passes `maxRedirections: 0` and re-checks every hop with assertPublicWebUrl. Read in the 2.3.0 source (guest-js `fetch`, commands.rs): only `maxRedirections` reaches reqwest; without it reqwest follows by default, so `redirect: 'manual'` did nothing and only the first URL was checked.
- research-map calls only searchWeb and capturePublicWebPage. readWebPage, captureLink and review/exploration-runtime search again or register sources.

## Tried and ruled out
- Testing P05's URL dedup through the real searchWeb proved nothing: searchWeb strips fragments and dedups before the caller sees results, so removing our normalization stayed green. Inject raw results through SourceDeps.search.
- A unit test with a mocked plugin-http cannot show the native redirect gap (the JS loop already handled a mocked 302); the real guard is asserting `maxRedirections: 0` is sent.

## Watch out
- searchWeb swallows abort (tries the next provider, may still return results): check signal.aborted after it, before classifying as unavailable.
- With maxRedirections 0 the 3xx headers reach JS `new Headers(...)`, which throws on a raw non-Latin-1 Location; not yet checked in the desktop app.
- src/lib/sync/onedrive.ts also relies on `redirect: 'manual'` alone; not examined or changed here.
- Native behaviour of the redirect fix is unverified (unit tests only prove the parameter is sent).
