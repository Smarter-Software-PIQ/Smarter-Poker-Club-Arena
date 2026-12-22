# horseKnockoutHeadIsCurrentNextHand: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: not graded. Its bars were written and hashed before any hand of the grade window was dealt and before any replay of the option (lane folder `plo-lead16-01BNteGa/evfix25/BARS-B.md`).

Built 2026-12-22 by PLO lead-24 worker evfix25.

## Why

In a progressive-bounty event half of a knocked-out player's head goes onto the winner's head, and every decision against the winner reads that head. The hand-integrity audit of Dec 15-22 found it unchanged on the winner's next hand in 380 of 460 cases, right one hand later: too low by half the knocked-out head, for every seat.

Two things are behind the next deal, not one. The heads are a cached read of the ledger, up to 20 seconds old in ordinary running and accepted up to 60. And the ledger itself is written by the elimination sweep after the hand: on 7,448 knockouts of Dec 20-22 the bounty settled a median 9.5 s after the hand (10th percentile 3.0 s, 90th 14.5 s), while the winner's next hand started a median 7.2 s after it. Only 2,744 of 7,442 (37%) were in the ledger before that deal. A fresher cache, or a refresh after the payment, could therefore not fix it.

## What It Does

The table that settled the hand knows the knockout first. At settlement it names it (`noteSettledTournamentKnockout`: who busted, and the winners of the pot with his last chips, by the same `attributeKnockout` the ledger uses). `TournamentPendingKnockouts.ts` works out each winner's head by the ledger's own split (`fn_collect_bounty`: shares by weight, the cash half floored to the event's unit, the rest onto the head). The raised heads are carried beside the ledger's as data (`bountyByUserAfterKnockouts`) until a ledger read that started after the bounty was collected is published, or 120 s.

With this option on, the outermost frame of `HorseLogic.decide` reads those heads in place of the older ones; everything below is unchanged. Off, the second map is ignored and every decision is the one it was. No identity is read, no draw is made, no money is touched: the ledger pays, and its value replaces this one when it is read.

Receipt: `horse_knockout_head_current_applied` (per hand too). It counts decisions made on a head the ledger read did not hold yet, not changed answers.

Not covered: a knockout whose table never names it (a hand voided and settled elsewhere) stays as before. The recorded public stage still stores the ledger's heads, so a replay of such a hand must rebuild them from the knockout rows; the receipt names the hands.

## Evidence

Not graded. Bars B0 to B5 (BARS-B.md): flag-off 0 differences; the head equals the ledger's to the cent; no other seat's head moves; decisions changed and their direction; value of the changed all-in calls; cost.

## Replay

- Replay: NOT RUN (the one grade runs on hands dealt from 2026-12-24 00:00 Chicago)

## Tests

`server/src/services/aKnockoutIsOnTheWinnersHeadAtTheNextDecision.law.test.ts`.
