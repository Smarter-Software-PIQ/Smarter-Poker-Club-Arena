# A Premium Day Pass Is Bought In One Server Transaction

Date: 2026-12-23. Migration: `20261223063806`. World Hub half: branch
`agent/cw-vip/day-pass` in Smarter-Poker-World-Hub.

## What Was Wrong

Nobody could buy a World Hub premium pass (25, 100 or 150 Diamonds for 24 hours).
Every tap on the popup's purchase buttons was refused by the database. One pass
has ever been sold, on 2026-03-01.

## Why It Broke

The purchase was written in the browser: it called `deduct_diamonds` with a price
the browser supplied, then inserted into `premium_feature_access` itself, then
tried to refund if that failed. On 2026-08-03 EXECUTE on the Diamond functions was
taken from browser roles, which was right (a browser that can set a balance can
mint), and `authenticated` holds no INSERT on the pass table. The game entry
charges were moved to a server route at the time. The pass purchase was missed.

## What Changed

- `fn_premium_pass_catalog()`: key, label, price and hours of every pass. The one
  place they are written. Prices are unchanged.
- `fn_purchase_premium_pass(user, feature key, request id)`: receipt, VIP refusal,
  active-pass refusal, debit through `deduct_diamonds` and the pass row in one
  transaction. A repeated request id gets its first receipt. There is no refund
  path, because there is no moment when a player is charged without a pass.
- Whoever already has the features is refused before any debit: VIP, Lifetime, the
  free first week, or an unexpired pass. The function asks `fn_vip_entitlement`
  (migration `20261223065216`) once it is installed; the two install in either order.
- `digital_purchase_receipts` accepts the kind `premium_pass`.
- Both functions are `service_role` only. No browser role gained any right.
- The pass keys are not rows of `feature_pricing`: a player may call
  `fn_purchase_feature_v2` directly, and it would charge and grant no pass.

The debit is journaled as `feature_unlock`, class `spend`, counterparty
`revenue:feature_unlock`, under `premium_pass:<user>:<request>`. The function
raises, undoing the purchase, if the debit's receipt says anything else.

## What Guards It

`tests/unit/premiumPassPurchase.pg.test.ts` installs the real migration over
production's own debit, classifier and register reader on a private PostgreSQL
server: purchase, replay, short balance, active pass, VIP, lapsed VIP, a pass row
that cannot be written, browser roles, and two connections at once (two requests,
and one request sent twice). World Hub's law
`__tests__/a-pass-is-bought-on-the-server.law.test.mjs` fails if browser code
debits Diamonds or writes a pass again.

## Left Alone

`premium_feature_access` still carries the row policy "Users can insert own
premium access". It grants nothing without the INSERT privilege, which no browser
role holds; the migration refuses to commit if one ever does.
