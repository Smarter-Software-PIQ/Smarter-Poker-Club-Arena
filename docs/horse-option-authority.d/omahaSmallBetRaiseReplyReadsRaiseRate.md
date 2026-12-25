# omahaSmallBetRaiseReplyReadsRaiseRate: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`). **Evidence NOT MET: not graded yet.** Bars written and
hashed before any option code (lane `plo-lead16-01BNteGa/raiseresp25/BARS.md`, sha256
`9f9d5e3fc374f8da3b8cb47a65922d8573c3b29d9d9c39e01b43b2cd2522b851`). Grade window: hands dealt from the first 00:00 Chicago
after the pin (lane `raiseresp25/job/WINDOW`). This file does not switch anything on.

Built 2026-12-22 by the PLO / NLH strategy lane, lead-24 worker raiseresp25, on the owner's orders: 2026-11-17 (verbatim)
"there should not be any blanket rules ... they must all be done by math, gto, players hand or preceived range of hands as
well as the opponents range of hand, equity, EV etc."; 2026-12-22 10:28 AM (verbatim) "HE HAS SAID THAT TO ME AND I'VE TOLD
YOU THAT WAS A LEAK BEFORE" and "THEY NEED TO SELF ADJUST TO REAL TIME PLAY, THEY HAVE INFO TO ALL THE REAL TIME DATA AND
PREVIOUS DATA".

## The Defect It Answers

A Horse bets under 40% of the pot on the flop or turn, one opponent raises, the Horse folds. The fold comes from a plan
fixed at bet time (fold to a raise when the bet-time equity is under 0.33) and from a price with one non-value share for
every raiser. How often this opponent raises small bets is not an input. Root cause and history (measured December 1 and
December 10, not shipped): `docs/horse-root-causes.d/a-bet-time-plan-folded-without-the-raisers-raise-rate.md`.

## What It Does

PLO4/PLO5 cash (tables and Lightning), one board, high only, no bomb pot, pot limit; heads-up; the flop or the turn; the
Horse made the street's first wager under 40% of the pot (the record's own size bucket); the other player raised once; the
call does not commit the whole stack; every rule's answer is a fold. `HorseOmahaSmallBetRaiseReply.ts`:

- The record: the raiser's own public rate of raising a first wager of that size on that street, decision HUD cell
  `f.rBet.s` / `t.rBet.s`. The engine's main thread builds the packet from the shared lifetime profile store and attaches it
  to the decision, so every worker and every replay reads the same numbers. It is not the per-worker opponent memory.
- Shrunk to the population rate by the record's own weight n / (n + k); read one standard error low.
- Stand down: no packet, no row for him, or a narrow-side rate at or below the population rate. The fold stands unpriced.
- Otherwise q = 1 - (1 - q_base) x population rate / narrow rate (q_base is the street verdict's own non-value share for a
  raise), and the street's own exact facing-bet verdict prices the call with that q: equity against the range, pot, call,
  rake, chips behind. On the turn the out-of-position seat is priced below the in-position seat (the engine's own
  position ratio, applied below the chips-behind ceiling that otherwise makes the two seats equal); the flop verdict takes
  the position itself.
- Where the price calls, the Horse calls. Fold to call only. Never a raise, never a whole-stack call, never call to fold.

Untouched: the river, first wagers of 40% of the pot or more, multiway pots, PLO6, hold'em, tournaments, bomb pots, and
every raiser whose record is not above the population rate. No person/Horse input, no account, no name.

## Prior anchor

- Baseline: the population rate of the cell (`opponent_hud_profiles` row `*`, by stake band; Dec 22: flop 0.12 to 0.14,
  turn 0.10 to 0.11) and the street verdict's own non-value share for a raise. At the population rate the price is the
  price the rules already used.
- Population weight: k / (n + k) with the statistic's own k (253.8 to 400 on Dec 22: players differ little in this cell,
  so a record needs a few hundred faced small bets before it moves the price). No sample threshold.
- Own record: the raiser's blended lifetime and recent counts of the cell, read one standard error low.
- No unshown cards: the option reads the public state, the decision HUD packet and the deciding Horse's own cards. The
  measurements below use Horse raisers' actual cards and people's hands shown at showdown; a mucked hand is never used.

## Evidence

Development data only (in sample, not the grade). Hands with a person Nov 22 - Dec 22 and Horse-only hands Dec 14 - 22,
PLO4/PLO5 cash, 5,395 raised first wagers; records as of the pull.

- Folds against raisers at the population rate are right on actual cards: PLO4 flop -4.2 +/- 0.3 bb a fold (n 808), PLO4
  turn -19.0 +/- 2.3 (n 128), PLO5 flop -7.2 +/- 1.5 (n 95), PLO5 turn -20.7 +/- 4.9 (n 17). The option stands down there.
- Raisers at the population rate hold non-value hands (made hand beats under 86% of random holdings) 14.3% of the time on
  the flop (n 1,264, 319 raisers) and 8.1% on the turn (n 209, 138 raisers); the verdict's q_base is 0.15.
- One record is far above the population rate: turn 256 raises of 1,185 faced small bets (21.6% against 10.8%), flop 415
  of 2,443 (17.0% against 12.0%). The formula gives q 0.40 (turn) and 0.33 (flop). His shown raising hands were non-value
  67% on the turn (n 12) and 54% on the flop (n 50): the formula is on the cautious side of what was shown. Against him the
  Horses folded 86% on the turn (n 146) and 60% on the flop (n 252).
- Realised result of real Horse calls of raises of their own SMALL first wagers, chips behind, against exact-card value
  with no later betting (stacks from the public node): flop in position -4.1 +/- 5.3 bb (n 262, realised 0.79 of the
  equity's pot share), flop out of position -2.9 +/- 11.1 (n 115, 0.86), turn out of position -6.9 +/- 16.7 (n 54, 0.75).
  Every size together, turn out of position: -46.3 +/- 6.9 (n 228). A turn call out of position with chips behind realises
  well under its equity; the option prices that seat at 0.785 (the engine's 0.85 times its own 0.85 / 0.92 position ratio).
- On the lane's real-decision fixture (87 decisions facing a person's raise of the Horse's own first wager), with a record
  of 30% over 2,000 faced bets: the law prints the fold to call counts; with a record at the population rate, a rare
  raiser, a thin record or no record: 0 changes.

## Replay

- Replay: NOT RUN (not graded: the grade window opens at the first 00:00 Chicago after the pin; the lane's raiseresp25/RUN-GRADE.sh runs it once)

## Tests

`server/src/engine/aRaisedSmallBetFoldReadsTheRaisersRaiseRate.law.test.ts`,
`server/src/engine/aRaisedSmallBetReplyIsFast.law.test.ts`.

## Watch And Rollback

- Any receipt of the option outside PLO4/PLO5 cash heads-up flop/turn, any raise, whole-stack call or call to fold change,
  any change against a raiser whose record is not above the population rate: roll back.
- `node scripts/ops/horse-option-switch.mjs set omahaSmallBetRaiseReplyReadsRaiseRate off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the base brain.

## Off Status

- Off status: dead. Retired unread 2026-12-23 for a fault in how its grade valued shown cards. Its successor is pull request #14125.
