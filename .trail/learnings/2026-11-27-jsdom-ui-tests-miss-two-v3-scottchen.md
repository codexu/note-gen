---
title: "jsdom UI tests miss two V3 app problems: next-intl has no global timeZone, and the shared Checkbox hides its check mark"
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
- Research map dates use `new Date().toLocaleString(locale, ...)` (src/app/core/main/research-map/research-toolbar.tsx).
- Research map dialogs use a native checkbox with `accent-ink` (research-ui.ts), as sidebar-v3/domains-tab.tsx does.

## Tried and ruled out
- next-intl `useFormatter().dateTime`: the app provider sets no timeZone, so every render logs IntlError ENVIRONMENT_FALLBACK. renderV3 in src/test/render-v3.tsx passes timeZone, so vitest stays green.
- components/ui/checkbox.tsx under V3: when checked, the mark is nearly the same colour as the box. The shared component was left as is.

## Watch out
- For UI work, run the page once in Chromium through tests/e2e/tauri-mock.ts, collect console errors and look at screenshots.
- A throwaway spec there must wait for the daily note to auto-open before opening an overlay, and use IDs dated in the past, or the app raises a clock warning.
