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
- `tests/a-public-arena-route-ships-with-discoverability.law.test.ts` refuses
  a public route that ships without title, description, canonical, JSON-LD or
  sitemap dating.

Inventory: `docs/seo/route-inventory.md`. Hardening: `docs/seo/hardening.md`.

January 1, 2027:

- Sign In is the first key on each page and comes back to the exact address that was asked for, query included.
- Each page names its own World Hub share card (World Hub #5493).
- `/unions` and `/advertise` are not public pages. The owner hid the union directory from players on
  September 5, and has not decided whether players see the sponsor door.
- Player pages no longer talk about Club Commander or about Horses, and the VIP price reads as a price.
- The web server change that serves each prerendered page is its own pull request.
