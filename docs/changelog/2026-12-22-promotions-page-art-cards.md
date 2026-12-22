# 2026-12-22 Promotions page: every offer is an art card

**Owner order (Dan, December 22, 2026, Claude chat):** "THE 'PROMOTIONS' PAGE WHEN CLICKED NEEDS TO BE FULLY
UPGRADED AND OPTIMIZED WITH THE SAME DYNAMIC IMAGES AND LAYOUTS LIKE THE TOURNAMENTS AND CASH GAMES, EACH PROMO
SHOULD HAVE ITS OWN SPECIAL LOOK AND FEEL ... IT NEEDS TO ENTICE ACTION", then "Create all new 'custom' promotion
only images for these", then, with 50 Nano Banana renders in Downloads, "wire these assets into the Promotions
page ... USE THE ONES YOU LIKE BEST."

## What changed

- `public/assets/promotions/`: 25 promotion-only images chosen from the 49 found (14 banners at 1600x800, 8 card
  icons and 3 count-box emblems cut out of their black backgrounds at 512x512), all named `...-v1.webp`.
- `src/lib/promoArt.ts`: the one library that names them. `freeBuyBanner(name)` gives a Free Buy the banner of its
  time of day.
- `src/components/lobby/PromoArt.tsx` and `ClubPromotions.tsx`/`.css`: every row under "Ready For You" and "More
  Ways To Earn" is now a card built like the lobby's tournament card: banner with the title on it, then a navy
  panel with the icon, the line and a blue action pill. Offers without a painting of their own use the slim strip
  with the fallback art. No handler, read, claim path or wording changed; the title is wrapped in a span, so
  `tests/components/ClubPromotions.test.tsx` reads the card through its button.
- The layout is the hybrid Dan chose from the three mockups ("GO WITH OPTION 1 TOURNAMENT CARDS, BUT I LIKE THE
  PILL SHAPE MENU ... AND I LIKE THE 2X2 UNDER THE LEAD BANNER"): what is ready now keeps full-width lead cards,
  every other offer sits two to a row, and one four-key pill menu filters the whole page: Active, Upcoming, Micro
  Tasks, All Offers. The pills also count what the page lists for the player (rewards ready now are Active, free
  events still to start are Upcoming). The page opens on All Offers; the choice is kept in `PromotionsPage:view`.
- Micro Tasks (Dan: "ADD IN A 4TH MICRO TASKS BOX NEXT TO UPCOMING AND BEFORE ALL OFFERS THAT WILL HAVE THE NEW PAY
  WALL PROMOTIONS FOR OTHER SITES") is its own pill and section. It has no offers yet and says so.
- Nothing sits on a painting (Dan: "MAKE SURE IMAGES AREN'T OVERLAPPING OTHER IMAGES"): the title has its own bar
  under the banner.
- `docs/art/matte-baseline.json` records the eight new images the matte detector reads above its floor, each with
  what was looked at: opaque banners with bright sky or light at the edge, and icons cut out of a black background.

## What is not in this change

- The 25 percent first-deposit bonus. Nothing pays it yet, and
  `20260829221751_a_promotion_cannot_advertise_a_prize_nobody_can_win.sql` is the rule: the banner ships with its
  payout, not before. Its art (`first-deposit`) is in the library and unused.
- The promo generating engine (operator tool that creates an offer from a template and picks its art), and the
  micro task offers themselves.
- Art still missing a painting of its own (they use the fallback or a near match): VIP signup, bonus spin, phone and email
  verification, trivia freerolls, daily challenges, bankroll challenge, achievements, leaderboards.

## Verified

`npx tsc --noEmit`; the promo, page-bar and asset tests; `npm run art:matte`; rendered at 390 px and 800 px through
headless Chromium from the real component.
