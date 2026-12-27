# Poker Arena Organic Discoverability

Round 2, 2026-12-27.

Public Poker Arena tool pages are now readable without a session and without
JavaScript. Signed-in players still get the live app at the same address.

- `src/lib/seo.ts` keeps only the discover path list in first paint.
  `src/seo/publicPageMeta.ts` holds each unique title, description and
  heading. `src/seo/publicPages.ts` holds the answer, facts, FAQ and links.
  The catalog stays out of the entry chunk.
- AuthGuard shows that page only when there is no session on web.
- The prerender writes each public route, the sitemap lists it, and
  `dist/llms.txt` names it.
- Origin Caddy serves `<route>/index.html` when the build wrote one, so the
  World Hub catch-all no longer has to name every new public file.
- `tests/a-public-arena-route-ships-with-discoverability.law.test.ts` refuses
  a public route that ships without title, description, canonical, JSON-LD or
  sitemap dating.

Inventory: `docs/seo/route-inventory.md`. Hardening: `docs/seo/hardening.md`.
