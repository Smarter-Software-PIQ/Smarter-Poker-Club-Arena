# An ordinary pot is not chip dumping (2026-12-22)

Incident `a2a10fe1` (money integrity, `vip_signup_promo_chips`, critical), first seen 2026-12-22 15:56 UTC.
Owner order, Dan, 2026-12-22: fix each alert at its root cause, find the similar ones, then harden them.

## What fired

Quincy8524 paid the 1 USD VIP signup. The 500 Diamonds were granted and the 25 promo chips were refused
with `chip_dumping_disqualified`. `smarter_private.vip_signup_promo_note_chips` raised the critical
`financial_alerts` row `9b561ec1`, as it is built to.

## The cause, read from rows

`smarter_private.bankroll_challenge_has_chip_dumping` treated every unreleased row of
`ca_promo_integrity_cases` between two people as a player being caught. That table is not a finding.
`fn_ca_promo_integrity_accept_hand` writes one row per winner of any cash hand in which a seat loses more
than half of its promo chips, so the 4x play-through follows the chips. On 2026-12-22 16:00 UTC it held 226
rows: 220 with amount 0, 219 marked `evidence_only`, none ever released (nothing reviews them).

Quincy8524's row: hand `96c229b9`, six seated, four in the pot, won from a player whose last 2.84 chips went in.

`20261218143127` removed this for pairs with a horse. The defect stayed for two people. It became common
once freeroll winnings were paid as promo chips (`20261219204119`): all five new person-to-person rows are
from 2026-12-21 and 22.

## Who it hit

7 of 383 real players were flagged on such a row alone, on pots of 1.21 to 7.91 chips:
halfevilsteve333, Michael5961, joshua198, dutchrudder, dead8pckt, Quincy8524, Kevin698.

- Quincy8524: refused the 25 chips of a paid VIP signup.
- Kevin698, dead8pckt, joshua198: Bankroll Challenge ended as `chip_dumping` between 80 and 93 minutes after it started.

BarryWhite and nevin also hold two such rows (82 and 157 chips, three hours apart). They are disqualified by
the pair detector's own `collusion_tracking` row and stay disqualified.

## The fix

`supabase/migrations/20261222161221_an_ordinary_pot_is_not_chip_dumping.sql`

1. The check no longer reads the promo integrity tables. Caught means a finding: a `collusion_tracking`
   `CHIP_DUMP` row between two people, an `anti_cheat_flags` row, or an owner disqualification.
   The hand recorder is unchanged and still moves the play-through with the chips.
2. The three ended challenges are corrected by the challenge's own rules, from the rows at install:
   Kevin698 (20.75 chips, earned credits only) and dead8pckt (10.08 chips, two tournament buy-ins) are active
   again; joshua198 took his last 10.15 chips to a table and lost them, so his entry reads `busted`.
3. Quincy8524's 25 chips are paid after install by calling `fn_sp_vip_signup_promo_claim_chips`, the door
   the payment webhook uses. It is idempotent and closes the alert itself.

No chips move in the migration. Nothing was taken from anybody.

## What keeps it fixed

- `tests/an-ordinary-pot-is-not-chip-dumping.law.test.ts`: the newest definition of the check never names
  a promo integrity table, still names the three findings, and the posted rules agree.
- `tests/unit/anOrdinaryPotIsNotChipDumping.pg.test.ts`: installs the migration's own statement on a real
  database. The same proof fails on the body it replaces ("an ordinary pot disqualified").
- `docs/BANKROLL-CHALLENGE-RULES.md` no longer lists the play-through record as a way to be caught.

## Verified before push

- Proof run on PostgreSQL 16: new body `PROOF-OK`; old body fails at the ordinary pot.
- The old body's md5 on that server equals production's (`6f3eeaa1874a4ceb98c8db0b0d156e58`), which the
  migration pins in its pre-flight.
- The correction query was run read-only on production: Kevin698 and dead8pckt active, joshua198 busted.

## Not changed, and why

- A real chip-dumping refusal of a paid signup still raises the critical alert. A paying customer refused
  what they bought is something the owner should see, and it is how this defect was found.
- The pair detector and its thresholds.

## Known limit

A single one-hand dump between two fresh accounts is not a pair pattern, so nothing flags it as dumping.
The promo play-through still follows those chips to the winner, and one phone and one device still get one
signup grant.
