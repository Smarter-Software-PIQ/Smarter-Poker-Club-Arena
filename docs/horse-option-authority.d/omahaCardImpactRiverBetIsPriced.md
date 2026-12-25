# omahaCardImpactRiverBetIsPriced: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by its declaration (`server/src/engine/horseOptions/declared/omahaCardImpactRiverBetIsPriced.json`) and register migration; read `=== true`; acts only with `omahaCardImpact` on, at PLO4/PLO5 cash river decisions, heads-up, nothing to call, where the engine's own decision is a bet that card impact does not class as a value bet. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5** (not graded yet: the grade window opens 2026-12-14 00:00 Chicago; bars written and hashed before any grade data, lane record `plo-lead16-01BNteGa/cardimpact20/BARS.md`). Built 2026-12-13 (lane lead-20, worker cardimpact20, branch `agent/plo-lead20/cardimpact20`). Nothing is switched on by the change that adds it; this file does not authorize switching it on.

## The Defect It Answers

Audit evoverride20 (lane folder `plo-lead16-01BNteGa/evoverride20/`, Dec 8-12 PLO4/PLO5 cash, replayed exactly): the card-impact rule (`omahaCardImpactRule`, `HorseOmahaCardImpact.ts`) overrules the engine's first price on about 44 decisions a week (27 with a person still in). Of 30 measured card-impact checks of the engine's bet, 26 are card impact's own price preferring the check (by its margin). 4 come from a categorical branch: a river bet that is not a value bet (the hands that call and beat it outweigh those that call and lose) was replaced by the check or a value bet "whatever its modelled fold equity", with no comparison to the bet's own price. In 3 of the 4, card impact's own figures put the bet above the check (bet +31.96 +/- 11.08 bb, check +11.54 +/- 8.17 bb, n 3; its fold share for the bet 0.64); in the 4th the check was worth 3.9 bb more.

## What It Does

When `opts.omahaCardImpactRiverBetIsPriced === true` (default OFF; off, card impact is byte-identical):

- At a cash river decision where card impact prices the engine's bet and that bet is not a value bet, the bet itself is a candidate beside the check and every value bet, priced by the same model card impact already uses for every candidate: its fold share against the line-weighted range, the chips won and lost when called, and the cost of being raised (`HorseOmahaCardImpact.omahaCardImpactDecision`).
- The bet stands when its EV is at least the check's and every value bet's. Any candidate worth more replaces it, exactly as the option-off rule would (no margin, as the branch it replaces). So nothing in that branch checks a bet its own price prefers, and no non-value bet stands that its price puts below the check: a river bluff is kept only where it is qualified by price, never by chance.
- It never touches the turn, a check, a value bet, a tournament, a nut-class rule, or the paired-board guards that run after card impact; it draws no random number and reads no identity.
- Receipts: `omaha_card_impact_river_bet_priced_kept` (per hand: the bet stood where the option off checks it), `_kept_stands` / `_kept_vetoed` (whether a later rule replaced it).

## The Showdown Share (measured, no change)

Card impact and the brain's equity estimate disagree on the hand's showdown share at these spots (card impact 0.41-0.45 against the first price's 0.18-0.38 in the audit). Both were measured against the realised share against the opponent's actual cards (a Horse's from the hand record; a person's only when shown at a real showdown) at every card-impact node of Dec 8-12 (turn and river, heads-up, nothing to call, PLO4/PLO5 cash; replay, one seed; lane record `cardimpact20/an/cal.txt`, `cal2.txt`):

- All known-card nodes, n 680 (370 hands): mean squared error card impact 0.1089 (SE 0.0068), brain 0.1141 (SE 0.0065), difference -0.0052 (SE 0.0047); bias card impact +0.033 (SE 0.014), brain +0.006 (SE 0.014). River n 281: 0.1756 vs 0.1828, difference -0.0072 (SE 0.0102).
- Real showdowns, n 413: 0.1349 vs 0.1356 (difference -0.0007, SE 0.0070); river n 208: bias card impact +0.045 (SE 0.028), brain -0.002 (SE 0.029). Without the most frequent person (61% of the person rows): difference +0.0045 (SE 0.0093).
- Where they disagree most (river, card impact at least 0.15 above the brain, n 57): card impact +0.089 (SE 0.059), brain -0.203 (SE 0.061).

Neither share is shown better calibrated; card impact's own is no worse on the primary measure, and it is the share its whole range model (who folds, who calls, who raises) is built on. So the option prices with card impact's own share and adds no second model. A later grade re-tests this on held-out showdowns (bar B4).

## Prior anchor

- Baseline: card impact's own model and priors (`OMAHA_CARD_IMPACT_PRIOR`), unchanged.
- Population weight: card impact's population priors (`OMAHA_CARD_IMPACT_PRIOR`: bets when checked to 0.45, bluff share 0.3, raise share 0.1) where the opponent is not measured; this option adds no table.
- Own record: the opponent's measured continue and river-call rates as card impact reads them (`HorseMind.omahaReadConditionalOf` through `omahaCardImpactRead`); this option adds no read.
- No unshown cards: public actions, the deciding Horse's own cards.

## What Was Measured

- Laws: `server/src/engine/aOmahaCardImpactRiverBetIsPriced.law.test.ts` (off identical; on, a non-value river bet is checked only when a candidate is worth more and otherwise stands; the turn, checks and tournaments untouched; one answer on every seed) and `server/src/engine/aOmahaCardImpactRiverBetIsPricedIsFast.law.test.ts` (ratio <= 4, telemetry off and on).

## Replay

- Replay: NOT RUN (not graded yet: the one grade runs on hands from 2026-12-14 00:00 Chicago once the minimum samples are reached, lane record cardimpact20/job/grade.sh)

## Off Status

- Off status: booked 2027-02-27. cardimpact20/job/grade.sh; needs 30 changes at about 0.6 a day.
