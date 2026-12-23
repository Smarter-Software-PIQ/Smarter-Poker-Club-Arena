# An Unplayed Diamond Spins Game Pays Its Guarantee After A Day (2026-12-22)

## Owner Rule

Dan, 2026-12-22 19:47 Chicago: "games are lost or voided 24 hours after they aren't played. make that a rule as well. and it auto pays 1.5x there spin in chips if not played".

## What Was Wrong

A bonus game won on the wheel could end only by its owner playing it. A full payout audit of production on 2026-12-22 found every paid prize correct and nine games that could not end:

- Five horses suspended from KINGS CLUB by the 2026-11-09 club split hold Mines awards from 2026-11-02. Start is refused ("Join The Club Before You Play"), so 6,641.20 chips of Midway cover stayed reserved. The split's preflight checked seats, tournaments and balances, not unplayed Diamond Spins awards.
- Two people left Donkey Cross rounds open (2026-10-26, 2026-12-13).
- Two people never started an award (2026-10-17, 2026-11-09).

Crash settles an abandoned round (20260923173830). The other games had no rule.

## The Rule

Migration `20261223021500`, job `diamond-spins-unplayed-games-24h` (every ten minutes), function `fn_diamond_spins_expire_unplayed`. After twenty-four hours:

- An award never started pays its sealed guarantee (150% of the spin, in chips) through `fn_diamond_game_pay_chips`, releases its reservation and becomes `expired`.
- An award whose owner is no longer an active member of that club is voided: reservation released, nothing paid.
- A Plinko batch begun and not fully released drops the rest through `fn_wheel_plinko_release` as the player. The batch was sealed when it began, so the player receives exactly the chips his own drops would have paid. A drop whose funding was refused is retried the way the player chose it.
- An open Donkey Cross or Mines round is finished through `fn_choice_act` as the player: one step if none was taken, then cash out. That door already pays at least the guarantee.
- A Diamonds card never picked is picked through `fn_wheel_diamond_cards_pick` (card one; the sealed permutation is uniform, so this is a blind pick). That door requires a live session and a schedule has none, so the rule enters as `service_role` acting for the card's owner.

The three doors the rule only calls are held to their contract (they exist and answer jsonb), not to a body: another lane may change what a door does inside, as `20261223012628` did when it added the end-of-game promo notice to `fn_wheel_plinko_release`. The rule runs at minutes 2, 12, 22, 32, 42 and 52.

Each settlement is one row in `diamond_spins_unplayed_settlements`. No payout arithmetic is added. The schedule is the owner's rule itself, not a repair loop.

## The Day Of An Open Round Runs From The Last Move

A round being played must never be finished under the player. `diamond_choice_rounds` has only `created_at` and a strict immutability trigger (`fn_choice_immutable`). Neither is touched. An `AFTER UPDATE OF picked` trigger (`diamond_choice_round_moved`) writes the time of each new pick to a side table, `diamond_choice_round_moves`, and the rule counts a round's day from there (from `created_at` for a round with no move). It reads the time again under the round's own locks before it acts.

Why this does not weaken the sealed round: the new trigger fires after the row is written, reads `NEW` only and returns `NULL`, so it cannot change a round; `fn_choice_immutable` and its `BEFORE DELETE OR UPDATE` trigger are not redefined, dropped or disabled; the migration refuses to run unless `fn_choice_immutable` is the body read on production (md5 of its source) and checks the same body and trigger again after its own DDL. The isolated test rewrites a sealed column, deletes a round and reopens a settled round after the migration, and each is still refused.

Plinko and cards count from the win: a Plinko result is already sealed, and a card is one pick.

## Who Reads The New Status

Two readers knew only `pending`, `starting` and `redeemed`:

- `fn_wheel_bonus_state` served every award to the game page, whose parser refuses any other status. One expired award among a player's last 50 would have left him on "Reconnecting To Your Wheel Award" for that game, with a new award waiting. It now serves no expired award, so cached and native clients need no change, and an old link to one answers "no award". That function also quotes the game, so the migration does not restate it: it patches three filters into production's md5-pinned text and holds the result to a declared md5. No payout input is named or changed.
- `fn_wheel_v2_welcome_spent` counted every award that is not redeemed at its full reservation. An expired welcome award would have gone on holding all of it for the rest of the budget's period (7 days today), leaving less for other new players. It now counts what was paid. The welcome award expired on the first run is older than that period, so it changes nothing today.

Both cases fail in the isolated test without the change.

## The Root Cause, Hardened

`fn_ca_horse_club_split_preflight` now reports the blocker `horse_unfinished_diamond_spins` when a horse holds an unfinished award, open round, Plinko batch or unpicked card in a club that is not its assigned club. The body is production's with one declaration and one blocker added; the law test takes them back out and compares the rest with production's md5.

The 2026-11-02 split operation is complete and admits no second operation, so this guards a rerun of that door. For every other way a member leaves a club, the 24 hour rule is the protection: an unstarted award is voided and its reservation released.

## Not Done, And Why

- Started work of someone who left the club (an open round, a Plinko batch, an unpicked card) waits: the doors pay into the club wallet of an active member, and the rule adds no second payment path. It is counted in the function's `waiting` result. None exists today.
- The two `wheel_batch_requests` rows left `prepared` (2026-10-25, 2026-11-03) stay as they are. The table has three states (`prepared`, `starting`, `complete`) and `complete` requires a receipt; a batch that never ran has none, and writing one would invent a record. Batches are retired (`fn_wheel_batch_begin` answers "Choose One Spin At A Time"), the rows hold no money and reserve nothing.

## Proof

- `tests/an-unplayed-diamond-spins-game-pays-its-guarantee-after-a-day.law.test.ts` pins the text of the rule.
- `tests/unit/anUnplayedDiamondSpinsGameSettlesAfterADay.pg.test.ts` applies the migration byte for byte to a scratch PostgreSQL holding production's own door functions (`tests/fixtures/diamond-spins-unplayed/live-doors.sql`, each checked against the md5 of production's `pg_get_functiondef`) and reads every outcome back: award paid exactly its guarantee, voided when the member is not active, round finished, last move respected, Plinko remainder paid once, card picked, reservations released exactly, a second run a no-op, a frozen platform waits, a PMW01 funding refusal leaves the work pending. The chip and diamond ledgers behind the doors are recording stand-ins in that test.

## Verify After Install

```sql
SELECT status, count(*) FROM public.wheel_bonus_awards WHERE created_at < now() - interval '25 hours' AND status = 'pending' GROUP BY 1; -- no rows
SELECT kind, outcome, count(*), sum(paid_chips) FROM public.diamond_spins_unplayed_settlements GROUP BY 1, 2;
```

Expected on the first run: two awards paid 1.50 each, five voided, two rounds finished.
