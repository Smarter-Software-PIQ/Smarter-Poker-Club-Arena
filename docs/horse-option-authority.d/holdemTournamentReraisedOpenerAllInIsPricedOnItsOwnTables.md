# holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; no switch row). Registered by migration `20261229195009_horse_option_register_reraised_opener_all_in_own_tables`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/ownline31/BARS.md`, sha256 `52cdd611a2258c1e...`; two amendments before the window and before the final pin: `ownline31/BARS-AMEND-1.md` `02cdd120c9b112d3...` set the fit window of the own line to the 13 whole days before the fit (the reason it gave, that older hands were gone, was wrong: most were still stored that day, although the database promises only 8 days; the window stands), `ownline31/BARS-AMEND-2.md` states what an unread event is and that every arm is handed the decision's own time), on hands dealt from the first Chicago midnight after the pinned build; one grade runs once from `ownline31/RUN-GRADE.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-26 by lane job ownline31 (worker rr31 under lead-27), the successor of `holdemTournamentReraisedOpenerAllInIsRobustlyPriced` (graded 2026-12-26, Evidence MET on Horse-only evidence, held from every acting state by its Standing Holds). The predecessor and the four older options of the family are unchanged. Diagnosis: `docs/horse-root-causes.d/the-reraised-opener-all-in-read-its-hurdle-from-a-table-refuted-against-people.md`.

## What It Does

The predecessor's node, prices and rule. No Limit Hold'em tournaments, preflop, not All-In-Or-Fold: folds, the Horse's one first-in raise, folds, one re-raise that is not all in, folds, and the Horse is to act with 40 big blinds effective or less. Aces, kings, queens and ace-king are never touched. ONE move, the all-in 4-bet, priced twice (as Horses answer; as people answer: they folded 10 of 172 to a 4-bet) and made, whatever answer was handed in, only where its value at the WORSE of the two beats folding, beats the call's price (only a hurdle) and is not under the measured value of the engine's own non-all-in 4-bet line. Otherwise the handed answer is returned untouched.

Two things differ from the predecessor:

1. **The 4-bet-line hurdle is read from a Horse-only table of its own** (`HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.ts`), not from `HorseHoldemTournamentReraisedOpener.data.ts`, the pooled table that the data refute against people. The option's module imports no refuted table (its law checks it), so the switch tool's check 11f has no row for it. The hurdle can only remove an all in.
2. **It stands aside in satellites and where the event cannot be read.** It prices only where the event SAYS it is not a satellite and its field is readable (`satellite === false`, players left above 0). A satellite, an event that does not state the fact (a satellite recorded before its entry closed has a stage with no satellite field), and the live engine's defaults for an event it holds no context for (satellite false, players left 0) are returned untouched and unpriced (counted: `holdem_reraised_opener_own_tables_satellite_aside_seen`, `..._event_unread_aside_seen`).

Said plainly, by the lane lead's ruling of 2026-12-26: a Horse-only hurdle creates no evidence against people. It removes a table-level block; whether the all in holds on hands with a person is for the grade's people bar, which is judged, not reported.

Where it and the predecessor are both on, this option's branch runs first and returns; the predecessor fires nothing (`docs/horse-option-preemption.json`, same-step order).

## What The Table Pools

Declared with its tests as `pools` in the option's declaration (2026-12-26, the fit's own rows; each opener one cluster; unit: realised chips from the 4-bet onward over the pot minus the cell's stored value).

- Strength of the opener's hand inside a tier (the stronger and the weaker half of the cell's hands): +0.0156 +/- 0.0362 (stronger half, n 3,087) against +0.0762 +/- 0.0830 (weaker half, n 719): not shown to differ (p 0.50); pooled.
- The re-raiser's seat (a blind, or any other seat): +0.0559 +/- 0.0395 (a blind, n 1,880) against -0.0011 +/- 0.0553 (another seat, n 1,926): not shown to differ (p 0.40); pooled.
- The size of the re-raise over the open (under 3 times, 3 times or more): +0.0611 +/- 0.0567 (under 3x, n 1,587) against +0.0027 +/- 0.0422 (3x or more, n 2,219): not shown to differ (p 0.41); pooled.

The other table it reads, `HorseHoldemTournamentReraisedOpenerAllIn.data.ts` (ranges, answers, realisation; Horses only), is the predecessor's and its pools are declared there.

## Prior anchor

- Baseline: the engine's existing preflop answer.
- Population weight: two Horse-only tables. `HorseHoldemTournamentReraisedOpenerAllIn.data.ts` (the predecessor's: hands 2026-12-04 to 2026-12-22 00:00 Chicago, both players Horses; repository fit `refit7.py`). `HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.ts`: the opener's non-all-in 4-bets at the node, hands 2026-12-13 to 2026-12-26 00:00 Chicago in which BOTH players are Horses (3,979 4-bets by 969 openers; repository fit `server/scripts/holdem-tournament-reraised-opener-fit/refit8.py`, reproduced cell for cell from the database pull, 14 of 14); each opener counted once in a cell; a cell needs 10 openers, 100 events and no opener over 30%, else it is not measured and never stops an all in (7 of 20 cells measured). The people's fold rate is their public action in no-limit hold'em, 2026-10-15 to 2026-12-21.
- Own record: not read. Both answers and the hurdle apply to every re-raiser alike; nothing reads whether he is a person or a Horse.
- No unshown cards: at a decision the engine reads public actions, stacks, the event's public kind and the deciding Horse's own cards; no person's play or card is in either table.

## Evidence

Not graded. What is known comes from the predecessor's grade and the re-reads of its window (its authority file): on Horse-only evidence a change was worth +2.370 +/- 0.286 bb when he never folds (n 1,288); in satellites the all in was priced 0.603 +/- 0.400 bb too high (n 349), which is why this option does not price them; outside bounty events 0.401 +/- 0.247 too high with satellites in (n 986) and inside them 1.328 +/- 0.339 too low (n 342), which is why its bars judge the price apart; with the knockout head supplied the knockout option changed none of the 2,979 bounty-event nodes. None of that is evidence for this build.

Development, not a grade: none is claimed here. A replay of the pinned build on the predecessor's already-read window is run by the lane (record `ownline31/dev/`), labelled NOT A GRADE, to prove the job's commands; its figures are development and are not copied into this file.

The bars (`ownline31/BARS.md` and BARS-AMEND-1 to -4): the predecessor's bars, with a people bar that is JUDGED (50 valued changes with a person dealt in and mean - 1.645 SE > 0; the job does not grade before 1,200 valued changes and 120 with a person dealt in, up to day 20, when it grades whatever the counts are), the price of the all in judged apart in bounty and non-bounty events and by format, a pair bar with `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` on a replay whose driver supplies the head, 0 priced or changed in a satellite event, and the HVH-TRN2 set replayed with the live switch rows of 2026-12-26. A pass without the people bar met allows watch-only at most.

## Replay

- Replay: NOT RUN (no audited set of opener-facing-a-re-raise decisions with both hands exists in the repo; the lane's one grade replays the window and the HVH-TRN2 set inside it)

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables.law.test.ts`: the module imports no refuted table; the own-line lookup against an independent reading of its table; every class at every node gives one answer (the all in) or every handed answer untouched, exactly by the rule with the OWN line; the prices are the predecessor's and the line read is not; a satellite and an event that does not say it is not one (the real stage producer through the real replay, and the live engine's defaults) are untouched where the predecessor prices them; strong hands and deeper stacks untouched; seeds; off is off; precedence over the five older options; cost. The generic final-step law covers it too.

## Off Status

- Off status: booked 2027-01-02. ownline31/RUN-GRADE.sh (bars ownline31/BARS.md and BARS-AMEND-1.md to -4.md): one build, one grade, on hands dealt from the first Chicago midnight after the pin; six days at the earliest, then day by day until 1,200 valued changes and 120 with a person dealt in are there; the last day is day 20, 2027-01-16.
