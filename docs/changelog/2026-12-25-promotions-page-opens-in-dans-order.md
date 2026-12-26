# The Promotions Page Opens In Dan's Order (2026-12-25)

Dan, on `/clubs/kings-club/promotions`:

1. The header image did not match the page. The mast borrowed the Club Control
   room and its dial. It now wears the promotions painting (crown, chips and
   gift) recut as a wide strip, `public/assets/promotions/promo-header-mast-v1.webp`,
   with the promo chips in the medallion.
2. "Offer Index Live" is removed. The pill menu sits directly under the mast.
3. The first promo under Verify Your Phone is the $1 VIP, shown only to an
   account that has not used it. The server's `menuOffer` decides
   (`vipDollarOfferOpen`): `intro`, `verify` and `term_ending` into `intro` show
   the card; `regular`, `member` and every other answer never do, so a used $1
   month never brings the card back. The regular $20 price is not a promotion
   and has no card on this page (the menu row still offers it).
4. Refer A Friend follows, then the Smarter.Poker Player Survey (the feed's
   featured first-party offer, 1,000 diamonds), which leaves once finished.

Later the same day: "A REAL DEPOSIT NEEDS TO BE THE TOP PROMO, 25% DEPOSIT
BONUS, BUT ITS ONLY ALLOWED TO BE USED ONCE, THEN DISAPPEARS". The first
deposit bonus is the first card on the page again. The server already pays the
25% once in a lifetime (one claim per player, per phone and per deposit) and
answers `claimed` after, and the page drops a claimed once-only campaign; a
later deposit bonus is a separate campaign and takes the top place when one
runs. Checked in production on 2026-12-25: one `deposit_match` campaign, 25%,
cadence `once`.

The four sit in one "Start Here" case under the deposit bonus and above Ready
For You and More Ways To Earn. Verify Your Phone moved there from Ready For You, so
that heading counts only the cards under it; the lobby button's count is
unchanged. The survey stays counted on the Micro Tasks pill, once.

Pinned by `tests/the-promotions-page-opens-in-dans-order.law.test.tsx`.

## There Is No $10 VIP Price

Dan, the same day: "THERE IS NO $10 VIP PRICE". A `comeback` state at $10
("Come Back For $10, Then $20/Month") was added to the menu row on 2026-11-27
with World Hub PR #3135, without his order. Production held 0 comeback
redemptions and 0 lapsed card subscriptions on 2026-12-25, so nobody was ever
charged it. The state, its price and its words are removed from
`src/lib/vipMenuOffer.ts`; an answer that still names it is read as unknown and
prints no price. The World Hub removes the checkout coupon and the server
answer in its own change. Pinned by `tests/vip-has-no-ten-dollar-price.law.test.ts`.

## The Deposit Text Names The Poker Alias

Dan, the same day: "WHEN THEY CLICK, AND THE TEXT IS GENERATED, IT SHOULD SEND
THE POKER ALIAS INSTEAD OF THE PLAYER NUMBER". The text a player sends to make
a deposit now ends "My Poker Alias Is KingFish On Smarter.Poker." in place of
"I Am Player 77 On Smarter.Poker." The page reads `profiles.alias` (falling
back to `username`) in the read that already fetched the player number, and
`depositTextHref` takes the alias. Pinned in
`tests/a-deposit-bonus-waits-for-its-host.law.test.ts` and
`tests/unit/promoCampaigns.test.ts`.
