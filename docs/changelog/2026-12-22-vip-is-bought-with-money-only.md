# VIP Is Bought With Money Only, And Four Pricing Leftovers Are Closed (2026-12-22)

Ruling (Dan): VIP is $1 for the first month, then $20 a month, and VIP is only
ever bought. A production audit on 2026-12-22 found four places that disagreed.
Migration `20261223045248_vip_is_only_bought_with_money_and_four_pricing_leftovers_are.sql`
closes them in the database; this pull request and its World Hub twin close
them in the code. Nobody's VIP, Diamonds, chips or owned items change.

## A. Diamonds bought VIP

What was there: a "Pay N Diamonds" button on every plan in the Marketplace
Membership tab, the same on the World Hub store page, World Hub
`/api/store/purchase-vip-with-diamonds`, the database functions
`purchase_vip_with_diamonds_atomic` (`_v2`, `_v3`), a Diamond payment method on
VIP gifts (`send_vip_gift_atomic`), and `vip_pricing` with three active Diamond
prices. One membership was sold this way (2026-11-02, 2,000 Diamonds); that
member keeps it.

Why it existed: on 2026-09-05 the three terms were each given a Diamond price
("VIP is monthly, yearly or lifetime"). The 2026-12-18 "VIP Is Only Ever
Bought" work removed every free grant but read a Diamond debit as a purchase,
and its law allowlisted the Diamond route by name.

What changed:

- `purchase_vip_with_diamonds_atomic`, the only function of the three that
  debited the wallet and wrote the membership, now refuses every call with
  `vip_is_only_bought_with_money` and touches nothing. `_v2` and `_v3` are left
  byte for byte: Card checkout's own health answer,
  `marketplace_phase7_vip_acquisition_mutex_version()`, reads `_v3`'s text and
  comment, and a NULL there would close Card checkout. The migration asserts
  that answer is unchanged before it commits.
- `send_vip_gift_atomic` is production's body with one refusal added: a gift
  paid with Diamonds is refused before any lock, debit or row. Card gifts,
  redemption, returns, reversals and Lifetime card settlement are untouched;
  none of them call either function.
- `vip_pricing` rows are switched off and a constraint keeps any row from being
  active. `fn_purchase_vip_card`, already a stub nothing called, is dropped.
- The Membership tab has no Diamond purchase: the button, its request, its
  recovery state and the three helpers in `marketplaceShared.ts` are deleted.
  Every plan shows its dollar price. The tab accepts the World Hub catalog
  whether it says `diamondCheckoutReady` true or false, so the two repos do
  not have to deploy in a fixed order.

## B. The app stores sold VIP at $9.99 and $99.99

`iap_products` held `poker.smarter.clubarena.vip.monthly` at $9.99 and
`.yearly` at $99.99, placeholder prices from the 2026-09-08 seed. The native
app is not shipped (`NATIVE_MARKETPLACE_PAYMENTS_READY` is false) and
`iap_events` is empty, so nothing was sold.

The two rows are deleted, not switched off: `fn_iap_settle_event` looks a
product up by id and never reads `active`, so an inactive row would still turn
a store event into VIP. With the rows gone it answers `unknown_product` and
files its own incident. That function is not edited. A constraint allows a VIP
store product only as monthly at $20. The client no longer builds a VIP store
request (`nativePurchaseRequestFor`, `purchaseNative`), because a store charge
for a product the settlement does not know would take money and grant nothing.

Still to build before VIP can be sold in the app: a store product at $20 with
the $1 first month, and the signup awards (25 promo chips, 500 Diamonds) on the
store settlement path.

## C. The emoji pack and the tag pack cost 1 Diamond

Both are permanent unlocks priced at 1 Diamond by the January seed
(`202601242300_vip_subscriptions.sql`) and never repriced. They are 200
Diamonds each now. `feature_pricing` has no price-version table:
`ca_commerce_price_versions` covers only the club and union SKUs in
`ca_commerce_products`, and the DR8 rule guards Diamond card packages. A
feature's price is its row, read server-side at the moment of purchase, and
each purchase keeps what it paid in `feature_purchases.cost`. Nobody owned
either pack when this was written; anyone who does keeps it. A constraint sets
a floor of 25 Diamonds on any permanent unlock. `FEATURE_PRICING` in
`VIPService.ts` follows.

## D. Two dead VIP definitions

`public.is_vip(uuid)` read `vip_subscriptions` only, so it answered false for
Lifetime and gifted members while every gate reads `profiles`. Nothing called
it (no function, policy, view, trigger, default, constraint, cron job, or line
of either repo), and anon could execute it. Dropped.
`feature_pricing.vip_tiers_included` listed bronze / silver / gold on three
rows; those tiers ended on 2026-09-04 and nothing reads the column. It is
emptied, held empty by a constraint, and commented. The column stays because
the schema manifests of both repos name it.

## What stops it returning

- Database: the refusing function, four constraints, and the function-lineage
  guard that refuses a superseded body.
- `tests/vip-is-bought-with-money-only.law.test.ts` (registered in
  `docs/laws.d/`): no source names the retired route or functions, the
  Membership tab carries no Diamond purchase, the catalog check never requires
  Diamond checkout, the app never asks a store for VIP, the pack prices and the
  floor hold, and no later migration may redefine the retired functions.
- `tests/unit/MembershipTab.test.tsx`: rendered with a catalog that still says
  Diamond checkout is ready, a full wallet and a pending Diamond request left
  in `sessionStorage`, the tab shows no Diamond control and never calls the
  retired route.
- World Hub: `__tests__/vip-is-only-ever-bought.law.test.mjs`, section 7.

## Verified

The migration was installed on a scratch PostgreSQL 16 holding production's
four function definitions (their md5 values matched production's, so the
pre-image checks ran for real) and stub tables: it committed, both probes
passed, a Diamond gift between two friends was refused with no debit, a card
gift was still created, and each constraint refused its regression. It has not
been installed on production by this pull request.
