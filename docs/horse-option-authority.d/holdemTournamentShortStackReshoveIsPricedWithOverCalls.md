# holdemTournamentShortStackReshoveIsPricedWithOverCalls: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261221122607_horse_option_register_short_stack_reshove_with_over_calls.sql`). Not graded yet: one build, one grade, on hands dealt from 2026-12-23 00:00 Chicago (lane `reshove22/job/grade.sh`, run by the lane lead through the lane's grade guard; it refuses below 400 changed node decisions or 150 with a person still in). Its bars were written and hashed before this code and before any hand of its grade window existed (lane record `plo-lead16-01BNteGa/reshove22/BARS.md`, sha256 `669374423d793b318c5b7150ea9c7a1e104bbefe743546f1804c2d804e279d78`, 2026-12-21 Chicago). This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-21 by PLO lead-24 worker reshove22 (branch `agent/plo-lead24/reshove22`), the successor of `holdemTournamentShortStackReshoveIsPricedOnEveryAnswer` (#13603, graded 2026-12-21: NOT MET on B3, B4 and B6a; its code, tables and law are unchanged by this option).

## Why

Settled on hands dealt up to 2026-12-20 only (the predecessor's grade window and before); the full numbers are in the bars and in `docs/horse-root-causes.d/a-grade-valued-unplayed-all-ins-with-a-size-blind-response.md`.

- The failed grade valued an all in production did not play with each answerer's call share read from his hand strength alone, pooled over every re-shove size, first caller only. Checked against 30,204 re-shoves really played at this node (Dec 4-20), that valuation was 1.19 bb too kind per jam (15-25 bb: 1.65); a size-aware valuation with over-calls and side pots is within 0.01 +/- 0.06 bb (by depth -0.08, -0.02, +0.06). So the grade could not say whether deep re-shoves lose.
- Valued that way, the predecessor's changed decisions are worth -0.078 +/- 0.201 bb (n 493). Deep re-shoves (15-25 bb) are not shown to lose (-0.063 +/- 0.483, n 151); its SHORT re-shoves lose (fold -> all in at 10 bb or less -0.315 +/- 0.117, n 171), because it priced the first caller only and short all ins are over-called.
- Its response table is keyed role, chips to add and price, with no key for the opener's seat or the answerer's stack share: on the Dec 18-20 answers the raiser folds 0.197 more than it predicted after a button open and 0.093 less after an early open; by role and by size alone the miss is hidden (largest 1.8 SE). At the 11-20 bb lone-open spot this makes the flat call right against an early open (+0.933 +/- 0.549 bb better than the re-shove, n 65) and the re-shove better against a hijack or cutoff open.

## What It Does

The same node, the same canonical every-answer logic and the same bounty stand-down as the predecessor (a Horse not in a blind and not yet acted, facing one non-all-in first-in raise and only non-all-in callers, 25 big blinds effective or less, Hold'em tournaments, not satellites, preflop, not All-In-Or-Fold; every priced node answered with the best of fold, call where legal and all in where offered, ties fold, call, all in, whatever the option-off answer was; never a non-all-in raise; never an open shove; in a bounty event it stands down where the Horse covers a live player or a bounty price option is on). It runs as the last step of the decision from `HorseLogic.holdemShortStackReshoveFinal`, ahead of both predecessors where its switch is on. It prices on its OWN module and tables (`server/src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.ts`, `.data.ts`, `.calib.json`):

- its own tables refitted on hands dealt 2026-12-04 00:00 to 2026-12-21 00:00 Chicago: the opener's range by seat and depth and the flat caller's range by depth (per hand class), the realisation of a non-blind call, the FIRST answer to the all in keyed role | the opener's seat | chips to add | stack share (covered, half or more, less), and the OVER-CALL after someone called it (role | chips to add). Each player once; a cell needs 10 players and no player over 30%; an own cell is pulled toward its parent by the level's measured weight and never more than one of its own SEs;
- the all in priced with up to three callers and side pots: the first caller by the first-answer table, every later player by the over-call table, each caller at the top of his range; the hero's share of a three- or four-way pot from a precomputed multiway table (a class against players holding the top t of all hands; no hand data), the heads-up layers by the class equity; losses weighted by the pairwise bubble factor;
- the call: realisation x equity against the opener's range x (pot + call) - call.

No random draw, no clock, no identity (people and Horses priced alike), no unshown card, never a named player.

Shared lines edited (the predecessors' behaviour is unchanged with this switch off): `HorseLogic.ts` imports the new module; `holdemShortStackReshoveFinal` gains one early branch to `holdemShortStackReshoveOverCallsFinal` when this switch is on; `holdemPremiumAggression` lets this option's priced answer stand (one line after the predecessors' line); the decision reset clears this option's pending verdict (one line). `aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts` gains this option's two entries.

Receipts: `holdem_tournament_reshove_oc_priced_seen`, `_oc_kept_seen`, `_oc_replaced_raise_seen`, `_oc_bounty_stand_down_seen`, `_oc_unpriced_seen`, `_oc_prize_zone_seen`, and the per-hand rule receipts `holdem_tournament_reshove_oc_fold` / `_oc_call` / `_oc_all_in` at the change site.

## Prior anchor

- Baseline: every answerer is the measured population of his cell (role, the opener's seat, chips to add, stack share); each player once.
- Population weight: an own cell is shrunk toward its parent by the level's measured between-cell variance, at most one SE.
- Own record: none; the measured cells only.
- No unshown cards: the engine reads only the deciding Horse's own cards and the fitted shares; the fit export never selects a person's cards.

## Evidence

Not graded. Before the grade only seen-data development work (hands dealt up to 2026-12-20), recorded in the lane log `reshove22/LOG.md`; none of it is a grade.

## Replay

- Replay: NOT RUN (the one grade runs the repo scorer on HVH-TRN2 restricted as its bar B6a; not run before it)

## Tests

`server/src/engine/aHoldemTournamentShortStackReshoveIsPricedWithOverCalls.law.test.ts`: fold, call and all in equal an independent calculation (lane `reshove22/job/indep22.py`: subsets of callers, its own multiway interpolation) to 1e-9 bb; the multiway table is the generated one, in class order, and reads sensibly; SELF-CALIBRATION: every own cell of every measured table within 2 SE + 0.003 of its own fit sample, and the first-answer table read through the pricing path within 2 SE + 0.003 of its fit sample by role x opener seat x size class, while the predecessor's table fails that check (the defect it guards); every own cell has 10 players and no player over 30%; registration, receipts and cost law; one answer for every handed answer at every own probe node; precedence over both predecessors; the bounty stand-down and the priced bounty node covering nobody; off is off; only fold, call or all in; other nodes and cash untouched; the same action and amount on seeds 1, 7, 42 and with Math.random replaced; cost at most 1.5x. `server/src/engine/aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts` covers it (also at a bounty event).

## Off Status

- Off status: booked 2026-12-28. reshove22/RUN-GRADE.sh; window from 2026-12-23. The lane expects it to fail B6a.
