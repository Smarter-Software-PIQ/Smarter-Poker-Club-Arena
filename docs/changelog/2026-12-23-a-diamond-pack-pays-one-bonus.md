# A diamond pack pays one bonus, decided by the server

Owner-approved 2026-12-22 (the VIP and diamond rewards plan). Migration `20261223112304`. Installs
after `20261223065439`, the activity cap, whose card settlement it pins. The World Hub store change
installs after this migration.

## What was wrong

The bonus was a number typed into `diamond_packages.bonus_diamonds` and copied into the store code: 5
percent, from $100 only. It could not depend on the buyer. Settlement also looked a purchase up by its
package name, so a cart ("Medium x2") matched nothing and, with DR8 in refuse mode, a paid cart would
have been credited nothing. No cart has been paid yet, so nobody lost anything.

## What it is now

`smarter_private.diamond_pack_bonus_terms`, one row per version:

| Buyer               | Bonus on a pack                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| Everyone            | 5 percent from $25, 10 percent from $50, by the price of the pack                                           |
| VIP                 | 10 percent on every pack; the better of the two, never both                                                 |
| First card purchase | The base diamonds doubled, up to 2,500 extra, once per person; the percentage when that is more (from $250) |

- **Decided at checkout, credited at settlement.** `fn_diamond_pack_freeze` writes the bonus, the VIP
  status and the terms version on the pending purchase, because the member sees it before paying.
  Settlement recomputes it from that quote under the profile lock and credits it in the same
  transaction. A membership that lapses in between does not lower it.
- **The double is asked again at settlement.** Of two open checkouts quoted the double, the first to
  settle gets it and the other gets its percentage. `smarter_private.diamond_first_pack_doubles` holds one row per
  person, written with the credit.
- **App store purchases** settle through the same function. They have no checkout here, so the bonus is
  decided at settlement, and they count as the first purchase.
- **Refund and dispute** are unchanged. They take back `diamonds_amount + bonus_diamonds` in
  proportion, and settlement now stores the bonus it credited. A refund does not give the double back.
  An app store refund is still only recorded, never clawed back, so it keeps the bonus too.
- **The 100-diamond first purchase reward** is separate and is paid as well: a first $1 pack is 100,
  100 doubled and 100 reward. A pack refund does not take that reward back. A member who bought before
  the reward existed gets it on their next purchase, but not the double.
- `diamond_packages.bonus_diamonds` is worked out from the terms by trigger, and is what a visitor sees.

## Cost, at one cent a diamond

|                         | Sales  | Bonus before | Bonus under these rules | More    |
| ----------------------- | ------ | ------------ | ----------------------- | ------- |
| 30 days to 2026-12-23   | $460   | $22.50       | $70.00                  | $47.50  |
| All time (22 purchases) | $1,619 | $75.00       | $202.10                 | $127.10 |

Of the $47.50, the double is $30.00 (two first purchases, one of $100), the ladder is $17.50 and the
VIP rate is $0. The double is capped at 2,500 diamonds ($25) a person, in the same terms row; without
the cap one first cart could have doubled $9,410.

## Screens

The Diamond Vault and the top-up window show the server's number and a short label (`+10% VIP`,
`First Pack`). The bonus lines of both were gold and are now the pale blue of
the Diamond Vault badge.

The top-up cards had a fault of their own, on main as well: art and copy shared one row of the square
shell, so "Diamonds" ran 28 to 31px past the black plate on a phone (48px on a desktop) and the bonus
line was 9 to 11px type. The art now sits above the copy inside the plate, the name and price sit under
the shell, and the bonus line is 12px. In the Diamond Vault the Popular and bonus badges shared a
corner, which the new $25 bonus would have shown; Popular moves to the left.
`tests/e2e/diamond-checkout-mobile.spec.ts` measures the text on the real components at 360, 390, 430
and 1280px.

## Guards

- `tests/a-diamond-pack-pays-one-bonus.law.test.ts`
- `scripts/ci/test-diamond-pack-bonus-postgres.mjs`: the migration over the production settlement,
  refund, dispute and app store bodies on a scratch PostgreSQL.
