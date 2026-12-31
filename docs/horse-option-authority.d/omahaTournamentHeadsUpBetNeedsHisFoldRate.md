# omahaTournamentHeadsUpBetNeedsHisFoldRate: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-27 by PLO lane worker bettor28 for lead-28 (branch `agent/plo-lead28/bettor-foldrate`), design option 3 of hupost28. Its bars (`BARS-HUBETFOLD.md`, sha256 `2e19ebe024ee58a51a538e6c974de5435688a1cfaf249beb8deeaee5e1223622`) were hashed on 2026-12-27 at 11:33 PM Central, before any replay of the option and before any hand of its window was dealt, and countersigned by lead-28. After the first development replay the rule was NARROWED from every turn and river bet to the three rolled sites: a change that only takes changes away, which the bars allow; every decision the option changes now was changed by the build the bars describe.

## Why

In an Omaha tournament a turn or river bluff and a thin bet are a frequency table and a dice roll. The reads that move the frequency are the deciding Horse's own, empty in a short match. Against one player the Horses made 56 such bets without asking his fold rate. Their results are not a loss: counted from the bet on they are +22.9 big blinds (21 river bluffs -2.8, 21 thin turn bets +16.1, 14 turn bluffs +9.6). An earlier version of this file said 145 big blinds were lost; that was the result of the whole hands, chips put in before the bet included (corrected 2026-12-28). The priced twins of these sites exist for cash only.

## What It Does

PLO4 and PLO5 tournaments, turn and river, nothing to call, one opponent left who is not all in: at the river bluff table, the flop/turn bluff table (on the turn) and the thin bet, the bet the roll produced is made only if `F x P + (1 - F - R) x (w x (P + 2B) - B) - R x B` is above `s x P` by 2% of the pot (`HorseOmahaHeadsUpBetNeedsHisFoldRate.ts`); otherwise the Horse checks.

- F: this opponent's fold rate to a bet of that size on that street heads-up: the equilibrium fold times people's measured multiplier for the game, street, line and size (`HorseOmahaPeopleFold.ts`), moved by his own lifetime public answers. No answer on record anywhere: F is 0, so a hand that needs folds is checked.
- R: his raise rate; the Horse gives the bet up to a raise. w and s: the Horse's exact share against the holdings that do not fold and against all of them.
- It only restrains: a rolled bet becomes a check. No bet is added, no size is changed, the value ladders are not asked, nothing facing a wager moves.
- It stands aside (the decision before) in cash, PLO6, Hi-Lo, Hold'em, on the flop, multiway, against an opponent who is all in, and with `omahaStrategyInTournaments` off.

Receipts: `omaha_tournament_hu_bet_fold_rate_seen` (occurrence counter), `omaha_tournament_hu_bet_fold_rate_checked` (per hand, the change). An error inside the rule is reported as `HorseLogic.omahaTournamentHeadsUpBetNeedsHisFoldRate` and the rolled bet stands.

## Prior anchor

- Baseline: the rolled bet (the decision with the option off).
- Population weight: people's measured fold multiplier (PLO4/PLO5 cash, people's answers only); the equilibrium fold where a cell is empty.
- Own record: the opponent's lifetime public answers to bets of this size class on this street heads-up, from the decision's HUD packet; not delivered to tournament decisions today, so until it is the rule prices on people's multiplier alone.
- No unshown cards: nothing reads a card that was not shown.

## Evidence

Not graded. Development replay (one player's 787 heads-up PLO4 Sit & Go hands; his record as of each hand on both arms; production's switch rows of 2026-12-27; memory off; draws 1/7/42): 592 turn and river decisions first to act or checked to; 57 changed, every one a bet that becomes a check, 0 added wagers. By the recorded branch: turn bluff table 10 of 11, turn thin bet 5 of 18, river bluff table 0 of 9, monster bets 0 of 57, priced value bets 0 of 21, strong bets 4 of 65 (seeds on which the replay reached a rolled site). The 21 changed decisions whose recorded action was the bet: he folded 7, called 13, raised 1; the Horse's result in those hands was +5.7 big blinds in all (+0.27 each) against +2.09 each in the 179 bets it keeps. That is not a value of the check, whose own result is not known.

## Replay

- Replay: NOT RUN (no graded replay; the development replay above is development data, not evidence of value)

## Tests

`server/src/engine/anOmahaTournamentHeadsUpBetNeedsHisFoldRate.law.test.ts` (a recorded turn bluff against a record that does not fold and one that does; a recorded river monster bet under every record; repair 1a's nodes; the price at its break-even points; cost).

## Off Status

- Off status: booked 2027-01-01. Its test is declared and countersigned (BARS-HUBETFOLD, lead-28, 2026-12-27): the window opens with hands dealt from 2026-12-28 00:00 Central, the first read is at 2027-01-01 00:00 Central if the minimums are met (200 changed decisions against Horses), then daily, the last at 2027-01-11 00:00 Central. It goes ON only on a pass.
