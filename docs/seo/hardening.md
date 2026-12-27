# Poker Arena Discoverability Hardening

Round 2, 2026-12-27. Each issue below is a way a public page shipped unread.
The guard named beside it is the regression lock.

## 1. Only Eight URLs Were Public

**What broke.** `https://smarter.poker/hub/club-arena/sitemap.xml` listed the
landing, Help Center and legal documents only. Cash games, tournaments, the
cashier, VIP, rewards and the other tools redirected signed-out visitors to
login, so a crawler never saw a unique page.

**Why.** `src/lib/seo.ts` treated every route not in `PUBLIC_ROUTES` as
private. That was correct for wallets and tables. It was wrong for tool pages
whose public explanation can be read without a session.

**Guard.** `tests/a-public-arena-route-ships-with-discoverability.law.test.ts`
requires every `PUBLIC_PATHS` entry to carry title, description, canonical and
JSON-LD, and requires every `PUBLIC_PAGES` entry to carry an answer, facts,
FAQ and internal links.

## 2. Deep Links Served The Landing Head

**What broke.** Live `/hub/club-arena/play` returned the landing title,
landing canonical and landing prerender. Google could file the tool URL as an
alternate of the arena root, the same defect `/legal` had on 2026-09-22.

**Why.** The World Hub catch-all forwards `/hub/club-arena/<route>` to origin
`/<route>`. Origin Caddy rewrote every extensionless path to `/index.html`,
even when the build had written `/<route>/index.html`. World Hub named only
the first eight prerender files explicitly. This change does not edit World
Hub; origin `try_files` serves the prerendered document when it exists.

**Guard.** The same law pins `try_files @route {path}/index.html /index.html`
in both origin Caddy declarations. `tests/prerenderLandingStaysInertOnDeepLinks.test.ts`
still requires the `/index.html` miss path so a private deep link keeps the
SPA shell.

## 3. A New Public Route Could Miss The Sitemap

**What broke.** `scripts/generate-arena-sitemap.mjs` refused a prerendered
route with no hand-typed `PRIORITY` row. That blocked shipping, but a route
added only to `seo.ts` and forgotten in the sitemap script still failed late,
and a route added to neither stayed invisible.

**Why.** The sitemap is generated from the prerender manifest, which is
generated from `PUBLIC_PATHS`. The extra hand list was a second source of
truth.

**Guard.** Unknown routes now take the default priority `0.5` / `monthly`.
The sitemap law still requires one `<url>` per prerendered public route. The
new law requires the generator to date discover pages from
`src/seo/publicPages.ts` and to write `dist/llms.txt`.

## 4. JSON-LD Organization Names

**What broke.** A public graph that named any organization other than
Smarter.Poker would mix club identity into product schema.

**Guard.** The new law reads every public JSON-LD graph and requires every
`Organization` node to be named `Smarter.Poker`. KINGS CLUB share previews
stay `noindex` and stay off `PUBLIC_PATHS`.

## 5. Signed-In Play

**What broke.** A public fallback that replaced the live tool for a signed-in
player would break cashier, tables and club operations.

**Guard.** AuthGuard still renders `children` whenever a session exists. The
discover page is only the signed-out fallback on web. Native builds keep the
in-app login. The new law pins that branch.

## 6. Copy Rules

Public copy is Title Case, uses no hyphens between words, no em dashes, no
`18+`, no `play chips`, no BB amounts, and no `no real money`. Account copy
says `No Buy In Necessary`. Club Arena displayed text does not use a dollar
sign; cash stakes are written as `2/5`. Diamonds copy is exactly
`Every Player Gets 500+ Free Diamonds When They Sign Up`. Club Commander is
not free for rooms.

## 7. The Discover Catalog Entered First Paint

**What broke.** CI refused the client build: initial load was 324kB gzipped
against a 320kB gate, and `src/seo/publicPages.ts` had entered the entry
chunk. Every player would have downloaded the full answer, facts, FAQ and
link catalog before first paint.

**Why.** `src/lib/seo.ts` imported that catalog so `resolveSeo` could name
each new public route. `RouteSeo` and `AuthGuard` import `seo.ts` on every
page, so the catalog rode along.

**Guard.** First paint keeps only the discover path list in `src/lib/seo.ts`.
Titles live in `src/seo/publicPageMeta.ts` and load with the discover
catalog. Help FAQ schema also loads with the Help Center. `seo.ts` imports
neither the meta table, `publicPages.ts`, nor `helpContent.ts`. The
prerender registers titles and FAQ schema before it writes HTML. The
discoverability law refuses those static imports. Main already sat on the
320kB first-paint gate, so the Help FAQ left the entry chunk to make room.
