# omahaRiverCheckedTurnBetReadsHisLineFrequency: Authority For The Live Switch

**Evidence NOT MET (2026-11-29): grades in progress (plo-lead7-01TLQer8/l11-linerec/BUILD.md).** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaRiverCheckedTurnBetReadsHisLineFrequency`; compiled scope 0 = PLO4 and PLO5). It acts only inside `omahaFacingBetPriorIsPeopleMeasured`'s heads-up river price: inert unless that option is on. Built 2026-11-29 by PLO-OWNER lead-11 lane LINEREC (session 01BbZPDk) on the owner's order of 2026-11-27 ("#1 priority ... the over folding bugs ... not just multiway, but also heads up").

**State: OFF** (release default: no switch row; never switched).

## The Defect It Answers

The largest heads-up river over-fold left is the river after a CHECKED TURN in single-raised pots (lead-11 RIVER and PLO4 lanes: PLO5 fold ~80% vs 44% break-even, PLO4 ~82% vs 42%). Against the average person those folds are right (people bet that river 29% of the time, mostly for value; the folded hands lose 5-12 bb per call against people's shown bets). The bettor who profits is the one who bets that river far more often than people. The record #12305 reads pools every river line, so nothing could tell him from an average person.

## What It Does

PLO4/PLO5 cash, heads-up, the river, a first bet (never a raise), single-raised or limped pot, the turn checked through, inside the people-measured facing-bet price:

1. His record on the line: OPPONENT-HUD's lifetime raw counter `r.probe` (his first river action with no wager yet on it and no wager on the turn, and whether he made the first wager; players and pot types pooled), shipped in the decision packet's raw lifetime map (`HorseMind.omahaCheckedLineRecordOf`). Shrunk to people's measured rate 0.264 (2,804 opportunities) by 23 pseudo-opportunities (between-people k 22.6).
2. Its lower bound at two standard errors must be above people's rate, or nothing changes: an average person, a thin record and a record within the error are never touched.
3. The bound is mapped to the heads-up line by odds ratio against people's heads-up single-raised + limped line rate 0.291, and read as VALUE FIRST: people who bet this line more often do not show measurably more bluffs (slope 0.18 +/- 0.39 of the non-value share on the frequency ratio, 66 shown bets), so his extra frequency is value until every value hand he can hold bets (people-measured 0.170 + 2 SE); only the rest is non-value.
4. The non-value share left moves people's share by odds ratio as the PRIOR MEAN of his shown-bet record (8 pseudo-bets), exactly where #12305 puts its share; his shown bets dominate as they grow. Fold -> call only.

No clamp of its own (the min is the physical bound of held value), no size rule, no identity input, no unshown card. It never raises. Receipts `omaha_river_line_frequency_read`, `omaha_river_line_frequency_called`. Staged for shadow re-decision on the river.

## Prior anchor

- Baseline: equilibrium. The balanced share for the price (`omahaEquilibriumAnchor`) weighs 30 pseudo-bets behind the people cell, unchanged.
- Population weight: PEOPLE-ONLY rate on the line record (0.264), its between-people spread (k 23), people's heads-up line rate (0.291), value-bet rate (0.128) and held-value share (0.170 +/- 0.019) from people's shown bets and checks.
- Own record: his own public line frequency sets the prior of his own shown river bets, which keep 8 pseudo-bets and dominate as they grow.
- No unshown cards: the measurement reads public actions and cards people showed at showdown; at decision time the option reads his public action counts and the deciding Horse's own cards.

## Replay

- Replay: NOT RUN (grades in progress)
