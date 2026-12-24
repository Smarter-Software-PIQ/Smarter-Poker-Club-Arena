# horseKnockoutHeadIsCurrentNextHand: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded. Its bars were written and hashed before any hand of the grade window was dealt and before any replay of the option (lane folder `plo-lead16-01BNteGa/evfix25/BARS-B.md`).

Built 2026-12-22 by PLO lead-24 worker evfix25.

## Why

In a progressive-bounty event half of a knocked-out player's head goes onto the winner's head, and every decision against the winner reads that head. The hand-integrity audit of Dec 15-22 found it unchanged on the winner's next hand in 380 of 460 cases, right one hand later: too low by half the knocked-out head, for every seat.

Two things are behind the next deal, not one. The heads are a cached read of the ledger, up to 20 seconds old in ordinary running and accepted up to 60. And the ledger itself is written by the elimination sweep after the hand: on 7,448 knockouts of Dec 20-22 the bounty settled a median 9.5 s after the hand (10th percentile 3.0 s, 90th 14.5 s), while the winner's next hand started a median 7.2 s after it. Only 2,744 of 7,442 (37%) were in the ledger before that deal. A fresher cache, or a refresh after the payment, could therefore not fix it.

## What It Does

The table that settled the hand knows the knockout first. At settlement it names it (`noteSettledTournamentKnockout`: who busted, and the winners of the pot with his last chips, by the same `attributeKnockout` the ledger uses). `TournamentPendingKnockouts.ts` works out each winner's head by the ledger's own split (`fn_collect_bounty`: shares by weight, the cash half floored to the event's unit, the rest onto the head). The raised heads are carried beside the ledger's as data (`bountyByUserAfterKnockouts`) until a ledger read that started after the bounty was collected is published, or 120 s.

The knockouts still owed are kept in `TournamentSettledKnockoutHeads.ts`, not in `TournamentBrainContext.ts` (2026-12-24, worker fix28): that file is graded source of `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole`, which is on, and this pull request leaves it byte-identical to main. The store reads the ledger's heads and the start time of the last published ledger read through that file's public functions. The event's unit comes from the tournament manager, which reads the event's club row (the three columns `fn_ca_tournament_unit_cents` joins) and says the unit at every write of that row (`TournamentManagerBase.publishTournamentUnit`). A unit not read yet is the named `UNIT_CENTS_ASSET_NOT_READ` (a cent: the value for every event that can exist today, no Diamond tournament can be created). Checked read-only against production for Dec 20-24 2026: see the pull request.

With this option on, the outermost frame of `HorseLogic.decide` reads those heads in place of the older ones; everything below is unchanged. Off, the second map is ignored and every decision is the one it was. No identity is read, no draw is made, no money is touched: the ledger pays, and its value replaces this one when it is read.

Receipt: `horse_knockout_head_current_applied` (per hand too). It counts decisions made on a head the ledger read did not hold yet, not changed answers.

Not covered: a knockout whose table never names it (a hand voided and settled elsewhere) stays as before. The recorded public stage still stores the ledger's heads, so a replay of such a hand must rebuild them from the knockout rows; the receipt names the hands.

## What It Is Worth Today

Measured on hands already seen (Dec 21, 6:00 AM to 6:00 PM Central), before the grade window; a size estimate, not a grade.

- 596 Horse decisions read an old head for a winner still in the hand whom the Horse covers. In 7 of them the winner was all in (4 more in the 12 hours before). Later decisions of the same hand mostly read the new head: the ledger had caught up.
- **On the live switches of that day the option changes nothing**: 0 of the 7 calls, and 0 of 394 replayed other preflop decisions, whatever the cards (all 169 starting hands for the calls, 21 for the others; another 195 were not replayed because the builder cannot deal a missing button or blind). The live all-in price does not count a head.
- It matters where a bounty price is on. With `holdemTournamentAllInPriceCountsTheBounty` on, 0.86 of the 7 calls change on average (fold to call, worth about 0.4 big blinds each at the right head) and 0.41 of the 394 (fold to all-in, about 0.05): one or two decisions in twelve hours. With `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` on instead, 0 of the 7 calls changed in this replay; that option was not checked further. 2026-12-24 (train27): that option is the head owner production runs since 12:24 AM, so `aKnockoutHeadThatIsCurrentIsFast` now states the four head owners in every arm and holds under both: on built hands (button jams 9 bb, the covering big blind decides, head raised from 16.00 to 32.00) the raised head turns 4 of 57 sampled hand classes from fold to call under either owner, and with this option on the decision is the same as on a ledger that already held it. The two never price one decision twice: this option only replaces the heads map before the decision; exactly one owner then prices it.

So this is a right number for the bounty options to stand on, not a gain by itself. The daily count is `scripts/ops/knockout-head-stale-daily-count.sql` (read only).

## Evidence

Not graded. Bars B0 to B5 (BARS-B.md): flag-off 0 differences; the head equals the ledger's to the cent; no other seat's head moves; decisions changed and their direction; value of the changed all-in calls; cost.

## Replay

- Replay: NOT RUN (the one grade runs on hands dealt from 2026-12-24 00:00 Chicago)

## Tests

`server/src/services/aKnockoutIsOnTheWinnersHeadAtTheNextDecision.law.test.ts` and `server/src/engine/aKnockoutHeadThatIsCurrentIsFast.law.test.ts` (the decision equals the one made on a ledger that already held the head; cost).

## Off Status

- Off status: needs a test. Its one grade (bars BARS-B.md of lane evfix25) runs on hands dealt from the first midnight after its release; the lane lead books the date.
