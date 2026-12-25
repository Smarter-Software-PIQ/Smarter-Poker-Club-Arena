---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/benchmark/theReplayedStateHoldsTheMinimumRaise.law.test.ts,
    server/src/benchmark/theReplayHoldsWhatTheFlooredDecisionRead.law.test.ts,
  ]
---

### The replayed state had no minimum raise, so a small tournament bet replayed as a check (found and hardened 2026-12-25 by PLO lead-26 worker replay35)

- Symptom: the guard's replay did not reproduce PLO tournament decisions after the flop: flop +4.8% +/- 1.4 (n 568), turn +2.9% (n 397), river +2.4% (n 288) on Dec 21-25. By the live record's branch: the value bets `o.strong_bet` (+10.5%, n 130) and `o.thin_bet` (+11.9%, n 67). At those nodes the live Horse bet, and the replay left the SAME branch with about the same equity and a CHECK on all three seeds (27 unanimous nodes), with no later step named.
- How it was found: one such node was replayed with the brain's reply printed whole: the bet branch returned `check` with no policy transition, no utility verdict and no fallback. The branch returns `betSize(...)`, which legalizes its bet (`HorseLogic.legalizeInner`): the least bet is `gs.minRaise`, the bet is lifted to it, and the amount is then verified against the node's raise bounds with a check as the fallback.
- Cause: every live decision is handed the controller's `minRaise` and `lastRaise` (`ServerTableEngineTurns`: `minRaise: state.minRaise`, `lastRaise: state.lastRaise`; the Lightning hand host the same). The stored public node keeps the actor's `minRaiseTo`, not `minRaise`, and `stateAt` built the replayed state without either. The least bet read as one cent, so a bet the brain sized under one big blind was not lifted to the big blind, failed the amount check and came back a check. A cash pot is rarely that small (a half-pot bet is under one big blind only when the pot is under two); a limped spin or heads-up pot is two or three big blinds, which is why the gap sat in tournaments and after the flop.
- Fix (replay tooling only): `ReplayLiveDecisionInputs.liveMinimumRaise`, applied by `withLiveChipState` beside the other chip fields of a live snapshot, rebuilds the figure from the node itself. It is exact wherever the node offers a sized wager: the controller builds `minRaiseTo` as the bet level plus `minRaise` for a raise and as `minRaise` for a bet (`HandController.getAuthoritativeActionState`). `lastRaise` is set only where the node proves it (an increment above the big blind is the last full raise); below that every reader takes the big blind, which is what an absent value gives. No figure for fixed limit or where no sized wager is offered.
- Measured (PLO tournaments, 2,135 decisions, with the same day's other fixes): flop +4.8% -> +0.1% +/- 1.1 (n 568), turn +2.9% -> +0.8% +/- 1.2 (n 397), river +2.4% -> +1.6% +/- 1.3 (n 288); all tournament decisions +4.4% -> +2.6% +/- 0.5 (PLO4 +2.0% +/- 0.7, PLO5 +3.7% +/- 1.0, PLO6 +2.2% +/- 1.5). What is left is before the flop (+5.3% +/- 0.9, n 882): `a-replayed-tournament-decision-has-no-payout-curve-or-field-stacks.md`. Cash decisions are in the last line of `the-replay-memory-never-saw-a-horse-only-hand.md`, measured with this fix in.
- HARDENING: `theReplayedStateHoldsTheMinimumRaise.law.test.ts`: on 80 hands played through the real `HandController` the figure rebuilt from the stored node equals the controller's own at every action that offers a sized wager (the old code carried none and fails A and B).
