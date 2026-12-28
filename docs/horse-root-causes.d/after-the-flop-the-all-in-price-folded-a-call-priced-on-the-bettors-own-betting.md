---
group: Opponent reads, every game (gate3, 2026-12-28)
options: [holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall]
guards:
  [
    server/src/engine/aPostflopReadPricedCallIsNotFoldedAgain.law.test.ts,
    server/src/engine/aPostflopReadPricedCallIsNotFoldedAgainIsFast.law.test.ts,
    server/src/engine/aPriceThatReadsThePlayerIsNotOverturnedByOneThatDoesNot.law.test.ts,
    server/src/engine/noOpponentReadWaitsOnARawHandCount.law.test.ts,
    tests/unit/postCutoverAudit.test.ts,
  ]
---

### After the flop the all-in price folded a call priced on the bettor's own betting, and eighteen later rules were outside the guard (one option built default OFF 2026-12-28 by PLO lead-28 worker gate3)

- Symptom: in the live route trails of 2026-12-23 and 2026-12-24 a Hold'em tournament Horse facing an all-in after the flop (the trail does not say which street) called on what it knew of the bettor (`step:maniac_call_down:fold>call`) and folded one rule later (`step:holdem_all_in_call:call>fold`). Both times the bettor was a person.
- Cause (`HorseLogic`, the reference pipeline): `maniac_call_down` prices the call on his own bet-when-checked-to rate. `holdem_all_in_call` runs after it (`holdemAllInCallReference`, the postflop part, `priceHoldemTournamentPostflopCall`) on the engine's equity, whose ranges are narrowed by his line as a regular's would be: how often HE bets is not in that price. Beyond a margin of 0.05 it folds the call.
- How it came to be: the all-in price was built a month after the maniac layer as the owner of every all-in call, and no test ran both on after the flop. The preflop half was found on 2026-12-27 (`a-hand-count-stood-in-front-of-a-credibility-test-that-was-already-met.md`); its keeper stopped at the flop because postflop had not been looked at.
- Fix (default OFF), `holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall`: the very call the maniac call-down made stands at the all-in call price. Nothing else changes.
- The guard had holes. The law of the order of prices read the `namedStep` sites of `HorseLogic.ts` whose name is a literal. Eighteen more rules run after the read-priced ones through `wagerStage`; neither the law nor the live counter saw them, and one had folded a read's call on the first day looked at (`omaha_facing_bet_ev`, PLO4 cash). One named step has a name computed at run time (`plo6RiverNutDiscipline`), and one rule runs in neither wrapper (`omahaRiverNutRaiseOnly`). All are listed now, each with its verdict and what was read for it.
- Not done, counted: 17 of the 58 later rules are still UNEXAMINED (all behind options that are off). The word stays in the list, and the law holds the number as a ceiling that may only fall. Each of the 42 counts in front of a read was read, and the four of the fast window were run through the engine's own arithmetic.
- Known blind rules, live, not repaired here: `paired_board_fold` (Omaha; another lane worker holds it) and `plo6RiverNutDiscipline` (PLO6 river: it folds on the cards and the board alone). The fast window's switch-on count of 8 binds for re-raises (0.97 is met by 4 to 7 straight in every cell): taking it away is play and needs its own option.
- A second cause, found by the review, live and not repaired: in PLO4/PLO5 cash, heads-up on the turn and river, `omahaFacingBetPriorIsPeopleMeasured` (on) puts people's share of weak bets in place of the read of the bettor. `omahaFacingBetEvCount` builds a fresh unknown read around that share, so the 1.3 times a measured maniac gets is dropped; a first bet is still moved by his own shown bets, a raise by nothing of his. A call that `maniac_call_down` made on his record can so be folded by a price that no longer holds it. The one such fold in the live trails read (hand a2c5a13e, 2026-12-23, PLO4 river, no person in the hand) was priced at -2.81 chips; whether it faced a bet or a raise is not in the stored record. Two repairs were built before this review and FAILED their grades: `omahaBettorRecordCoversRaisesAndEveryHand` (13 added calls against people at -28.8 bb each) and `omahaObservedManiacBetIsPricedOnHisOwnRecord` (it removed 89 winning calls). So the hole is real, and what belongs in it is not known.
- What is NOT fixed, said plainly: the option is OFF and ungraded; nothing changes in play until it passes its test.
- HARDENING. (a) The order-of-prices law covers literal steps, the one computed step, and stages; it asks a verdict and what was read for it, and holds the number of UNEXAMINED rules as a ceiling. (b) `opponent_read_price_changed_by_later_rule_seen` counts, in steps and stages, a rule not known to read the player that undoes the answer: its first live reading says which rule to examine first. It is not asked to read 0 while rules are open. (c) The post-cutover audit fails when `opponent_read_credible_but_withheld_seen` fires after its option is on (`MUST_READ_ZERO_ONCE_ON`): it reads the switch rows, so no one has to arm it.
