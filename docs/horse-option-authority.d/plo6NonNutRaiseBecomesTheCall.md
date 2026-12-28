# plo6NonNutRaiseBecomesTheCall: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-28 by PLO lane worker bettor3 on lead-28's ruling of the same night (branch `agent/plo-lead28/plo6-raise-needs-the-nuts`). Its bars (`BARS-PLO6RAISE.md`, sha256 `3bce584816bedb831c23f27c27f17bcc07dadcc3b5de9097ecf26c332db31d51`) were hashed before any code and before any replay of the option.

## Why

The owner's two raise rules (2026-11-15: a hand that is not the nuts does not raise the turn or river; a draw does not raise out of position) sit behind the PLO4/PLO5 game gate. PLO6 enters it only with `omahaStrategyInPlo6`, which is held off. So neither rule ever ran with six cards, in cash or in tournaments. Counted heads-up against people, Dec 13 to 27: 5 of 9 PLO6 cash raises on the turn or river were not the nuts, and 1 of 11 flop raises was a draw out of position; PLO6 tournaments had 2 raises, neither of that kind.

## What It Does

PLO6 high, one board, cash and tournaments, facing a wager after the flop, any number of opponents. A raise, or an all-in for more than the call, becomes the call when (a) on the turn or river the hand is not in the nut class the PLO4/PLO5 rule keeps, nor the turn combo draw in position that rule allows; or (b) on the flop or turn, out of position, it is a draw the PLO4/PLO5 bar names. It is never a fold: the PLO4/PLO5 rule hands the refused raise to an exact price, and for six cards the turn has none.

- Untouched: every other game, bomb pots, All-In-Or-Fold, Lightning, Hi-Lo, more than one board, a call for the whole stack, every decision that is not a raise.
- Step: `plo6_non_nut_raise_becomes_the_call`, right after the turn and river nut rule; listed in the tiny-bet census as a rule that never folds a call.
- Receipts: `plo6_non_nut_raise_called` (per hand, the change), `plo6_non_nut_raise_draw_seen` (occurrence counter). An error is reported as `HorseLogic.plo6NonNutRaiseBecomesTheCall` and the raise stands.

## A point for the owner before it is switched on

His order of 2026-11-17 and 2026-11-20 is that no decision rests on a blanket rule, and `plo6NoMultiwayBetWithWeakMadeHand` is held off under it. This option is a hand-class rule too. It is declared as his own game rule, as `omahaPricedRaiseNeverMakesNonNutRaise` is, because it only withholds a raise he ruled out.

## Prior anchor

- Baseline: the raise (the decision with the option off).
- Population weight: none. Own record: none.
- No unshown cards: it reads the Horse's own hand, the board and the seats.

## Evidence

Not graded. The hands it is graded on are dealt from Dec 29 2026 00:00 Central (the lead's countersign of the bars).

What it does on hands already seen (heads-up PLO6 against people, Dec 13 to 27, opponent memory on, seeds 1, 7 and 42): of 850 recorded decisions 8 change, 7 on the turn in cash and 1 on the flop in a tournament. All 8 are a raise that became the call; one (hand 63486023) changes on one seed of three. No fold, bet or raise is a new answer. This shows scope, not value: no result of those hands was read.

## Replay

- Replay: NOT RUN (the seen-hands check above shows scope only; the graded window opens Dec 29 2026)

## Tests

`server/src/engine/aPlo6RaiseThatIsNotTheNutsBecomesTheCall.law.test.ts`.

## Off Status

- Off status: needs a test. The bars are hashed and countersigned by the lead; the window starts Dec 29 2026 00:00 Central.
