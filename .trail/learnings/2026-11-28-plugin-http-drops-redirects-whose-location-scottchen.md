---
title: "plugin-http drops redirects whose Location has raw non-Latin-1 bytes: the capture fails safely instead of following"
author: Scottchen
date: 2026-11-28
branch: almanac/vam-96-10-p10
cost: { minutes: 29, tokens: 337041 }
touches:
  - src/lib/web-capture/service.ts
---

## Decided
- With maxRedirections: 0 (src/lib/web-capture/service.ts) native UAT never followed a redirect to a private address; percent-encoded Chinese redirects work and finalUrl is the real destination.

## Watch out
- A raw UTF-8 Chinese Location, even public to public, is not followed. plugin-http 2.3.0 returns header bytes as UTF-8 and its JS does `new Headers(responseHeaders)`, which throws on chars above 255 (reproduced in Node, WebView error not captured).

## Tried and ruled out
- V3 add-source cannot be used to verify finalUrl: it stores only the URL. The classic record dialog stores canonical || finalUrl in marks.url.
