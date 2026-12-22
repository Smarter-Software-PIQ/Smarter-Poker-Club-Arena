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
- `PageBar` metrics take an optional `icon`; the Promotions page gives Active, Upcoming and All Offers their
  emblems, and the boxes now also count what the page lists for the player: rewards ready now (Active) and free
  events still to start (Upcoming), on top of the club's own offer rows.

## What is not in this change

- The 25 percent first-deposit bonus. Nothing pays it yet, and
  `20260829221751_a_promotion_cannot_advertise_a_prize_nobody_can_win.sql` is the rule: the banner ships with its
  payout, not before. Its art (`first-deposit`) is in the library and unused.
- The promo generating engine (operator tool that creates an offer from a template and picks its art).
- Art still missing a painting of its own (they use the fallback strip): VIP signup, bonus spin, phone and email
  verification, trivia freerolls, daily challenges, bankroll challenge, achievements, leaderboards.

## Verified

`npx tsc --noEmit`; 59 test files / 640 tests around promos, page bars and assets; rendered at 390 px and 1000 px
through headless Chromium from the real component.
