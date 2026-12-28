# holdemFlopTurnClosingRaiseCallIsPriced: Authority For The Live Switch

**State: LIVE ON since audit #300, 2026-12-28T17:24:47Z.** (ships dark; default OFF in source, read `=== true`; no switch row). **Evidence MET** (graded once,
2026-12-28 4:34 AM Chicago, through the lane's grade guard: `STATUS=CLEAN`, job exit 0, bars B0 to B6 passed). Window: hands
dealt 2026-12-23 00:00 to 2026-12-28 00:00 Chicago. Graded build: `2445ec055519765aff9fc87ea6d9fbc067e09433`. Bars written and
hashed before any option code (lane `plo-lead16-01BNteGa/raisefold24/BARS.md`, sha256
`68ac86ed333d020b6b6bfa9dff0526ca067248b450bb6b8b42d5232bdc489784`). The gain is measured against Horse raisers; against people
it is a direction on 7 folds. This file does not switch anything on.

Built 2026-12-22 by the PLO / NLH strategy lane, lead-24 worker raisefold24, on the owner's orders: 2026-11-17 (verbatim)
"a blanket rule shouldn't be allowed to effect a decision, they must all be done by math, gto, players hand or preceived
range of hands as well as the opponents range of hand, equity, EV etc."; 2026-12-22, to find every mistake Horses made
against people and correct it.

## Off Status

- Off status: ready. Graded once 2026-12-28 on 2445ec055519, every bar passed. Left before the switch: an independent ACCEPT of this file's sha256, and the lane lead's own switch write.

## What It Does

NLH cash (table and Lightning), one board, flop or turn. The Horse made the street's first wager, the only live opponent
raised it once, a call closes the betting, the hand beats 85% of holdings or more, and the decision so far is a fold or a
call. `HorseHoldemClosingRaisePrice.ts`: win share x (pot + call - rake) - call, against zero for a fold. The range is
`HorseHoldemClosingRaiseRange.json`. A decision changes only when the value clears one standard error. It never raises,
applies no equity floor, draws nothing at random and reads nothing about who the raiser is.

Untouched: first bets (`holdemFlopTurnCallReadsTheBettorChangeAware`), a third or later wager of the street, chips behind
after the call, multiway pots, hands below the 85th percentile, the river, tournaments, every other game.

## Prior anchor

- Baseline: people's shown first raises that closed the betting, NLH cash flop and turn, Nov 1 to Dec 22 2026: 58 raises, 30
  players, each player counted once, the largest 12% of the raises. A mucked hand is never used.
- No unshown cards: only hands people showed are used. Check of what that misses, on Horse raisers with every card known: actual minus shown-range win share +0.002 +/- 0.023 (n 238).
  Applied, and its error is part of the margin.
- Pooling tests: hand classes 85th to 100th percentile p 0.37, flop and turn p 0.51 (pooled); below the 85th percentile,
  a third wager and chips behind each p < 0.001 (kept out of scope).
- Population weight: all of it; the range is not moved by anything about the raiser.
- Own record: none is read; every raiser is priced on the same range.

## Evidence

Development data only (in sample, not the grade): 40 Horse folds in the spot, every card known, +107 +/- 21 bb each. 267
calls really made: realised minus priced +0.1 +/- 6.1 bb. Against Horse raisers people's range is on average 0.11 too
generous in win share; the changed folds are still right because break-even is about 0.28.

### Grade 2026-12-28

One grade, `raisefold24/RUN-GRADE.sh 2026-12-28`. The guard's line: `GRADE-GUARD 2026-12-28 04:34:25 CST name=raisefold24
STATUS=CLEAN job_exit=0 exit=0 detail=job exit 0, no sub-step failed, every expected output has rows`. Two re-pins before any
grade (Dec 24) moved the build only; bars and window did not change. Verdict, copied unedited (sha256
`b18cebdb3954abcd74286484fd28d630716f3c2d6fdfe41e2319cd80637357ca`):

```text
valuation gate: realised minus value on real calls -1.5 +/- 5.2 bb (n 310)
fold -> call, Horse raisers: +89.1 +/- 20.8 bb each (n 33, 32 raisers; without the 3 largest +71.1)
call -> fold, Horse raisers: n/a bb each (n 0) UNTESTED
  percentile 0.85-0.93: +82.5 +/- 25.5 (n 24)
  percentile 0.93-1: +106.7 +/- 32.8 (n 9)
changes outside the node: 0 of 8847 decisions
PEOPLE (direction only, on the shown range): 7 changes, 6 people, +93.1 +/- 19.4 bb each
B0: PASS
B1: PASS
B2: PASS
B3: PASS
B4: PASS
B5: PASS
B6: PASS
VERDICT: Evidence MET
```

- Graded-Code: sha256 4e6265c430a657a14cfcbce859cc699ed81e5ad78133dcd86a6f865fa788cac8; files server/src/engine/HorseHoldemClosingRaisePrice.ts, server/src/engine/HorseHoldemClosingRaiseRange.json; graded 2026-12-28 on 2445ec055519

Both files are byte-identical on the graded build and on main `aabb360ff464`, and so is the text of the call site,
`HorseLogic.holdemClosingRaisePriced` (104 lines; not in the hash, the shared file has no region marker for it).

How the job compared. It handed each RECORDED fold or call to the option's own step, on and off. The baseline is therefore the
action the Horse really played, not a replayed one: all 40 changed decisions are folds in the stored hands, cash, one board, no
bomb pot, no straddle, not All-In-Or-Fold; 27 at a table, 13 in Lightning. No opponent memory was used, and the step reads
none. What the job did not test is the rest of the decision, before and after that step. That was read afterwards:

### The whole decision on main, 2026-12-28

Not a grade. 8,838 of the 8,847 graded decisions (6 hands are not in the lane's hand bank; none held a change) were decided by
the whole engine on main `aabb360ff464`, with production's switch rows of 2026-12-27, seeds 1, 7, 42, and each deciding Horse's
OWN opponent record as of the hand (median 13 hands per opponent on Dec 23 to 25; empty in 52 of 4,873 views).

- With the option on, all 40 graded decisions are calls on every draw, and so are the other 258 of the class.
- With it off, 38 of the 40 fold on at least one draw, 32 on all three. The other 2 already call: the brain's estimate is a
  random sample and there it lies over its bar today. Where the live record keeps its own draw (279 decisions at the node, 23 of
  the 40), the option-off engine on that draw plays what production played on 277, all 23 folds included.
- The live record of each of the 40 folds was read: the brain itself chose every one; none is a refused or fallback answer.
- 7 more decisions of the class change on a draw: production called, the option-off draw folded.
- With opponent memory off, only 4 of the 40 fold: a replay without memory would have hidden the option.
- 0 changes outside the node, 0 bets or raises added, 0 size changes.
- Every answer of both arms passes the client's own checks (receipt, phase 6, phase 7). Beside each changed answer, copies with
  a broken decision chain or a different final action are refused (`policy_graph`).

The option cannot fold a call at a token price: in a sweep of every flop and turn board (all judged hands on the flop, one in ten
on the turn) its win share plus one standard error never fell under 0.408, and at a price under 0.15 a fold needs under 0.167
(lane record `hetiny3/CLOSING-RAISE-AT-A-TOKEN-PRICE.md`).

The engine release of 2026-12-28 7:00 AM Chicago is `8d316878ae25`. The 476 hands at the node were replayed on `f70316dfa88e`,
its close ancestor, and both arms equal main on all of them; between the two only records, counters, `/health` and tests changed
(diff read, not replayed).

Changed on main since `aabb360ff464`, up to `77fe6706ecbb`: nothing in this option's price, range table, declaration, law, receipts
or call site. The shared `HorseLogic.ts` took six other merges (#14817, #14819, #14850, #14863, #14869, #14871); the whole
decision was not replayed on them when this was written.

What the evidence does not show: that the calls win against people. 7 folds to 6 people were priced on the range people show;
none of those raisers' cards is known and none was read. The median changed call puts in 84 big blinds.

## Interaction

- It runs after every facing-bet option of the reference and before `holdemCashWeakPairTurnCallIsPriced` (OFF). With both on, that rule
  folds 5 calls of this option's class again (all of them calls production made; none of the 40 graded changes). One spot
  must have one price: do not switch the second one on without a ruling on who owns it.
- `holdemFlopTurnCallReadsTheBettorChangeAware` (OFF) owns the street's first bet, this option the first raise: no shared spot.
- The later tournament, river, preflop and Omaha rules do not reach its node. None overturned it in the replay above.

## Replay

Machine-read (README.md, "The Replay row"); written by the committed scorer, copied unedited.

- Replay: fixed 1; newlyWrong 0; changed 1; unchanged 2733; unjudged 0; set HVH48-D Hold'em cash vs people 48h; scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 2734 of 3891; memory off

What this row is. The audit of 2026-11-19 of Horses' Hold'em cash decisions against people, replayed 2026-12-28 on main
`aabb360ff464` with production's switch rows, off against on, by the committed placer, harness and scorer. It says little by
itself: the set reaches the changed spot once (a fold the audit calls wrong becomes the call it names). It lies inside the window
the option's range was fitted on, and it was replayed without opponent memory, whose history for November is not on the lane's
disk. The grade above carries the evidence.

## Tests

`server/src/engine/aHoldemClosingRaiseCallIsPriced.law.test.ts`, `server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts`.
Fit: `server/scripts/holdem-closing-raise-fit/` (pull.sql, fit.py).

## Watching It After The Switch

- Count: decisions whose stored record names this option (`op`), valued from the decision (the Horse's stack at the end
  less its stack at the decision; a fold is exactly 0). Expected about 8 a day: 6 to 7 against Horses, 1 to 2 against people.
- Switch it off when: the running sum over all raisers, over people or over Horses reaches -700 big blinds; or, read at 20
  calls and every 10 after, the mean plus one standard error is under 0; or the option acts outside a flop or turn of No
  Limit Hold'em cash; or `HorseBrainDecisionRefused` fires on a decision that carries its receipt.

## Rollback

`node scripts/ops/horse-option-switch.mjs set holdemFlopTurnClosingRaiseCallIsPriced off --rollback --reason <text> --authority <ref> --changed-by <actor>`. Off is the base brain.
