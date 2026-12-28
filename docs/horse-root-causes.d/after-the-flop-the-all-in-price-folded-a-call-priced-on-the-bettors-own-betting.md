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

- Symptom: in the live route trails of 2026-12-23 and 2026-12-24 a Hold'em tournament Horse facing an all-in on the flop called on what it knew of the bettor (`step:maniac_call_down:fold>call`) and folded one rule later (`step:holdem_all_in_call:call>fold`). Both times the bettor was a person.
- Cause (`HorseLogic`, the reference pipeline): `maniac_call_down` prices the call on his own bet-when-checked-to rate. `holdem_all_in_call` runs after it (`holdemAllInCallReference`, the postflop part, `priceHoldemTournamentPostflopCall`) on the engine's equity, whose ranges are narrowed by his line as a regular's would be: how often HE bets is not in that price. Beyond a margin of 0.05 it folds the call.
- How it came to be: the all-in price was built a month after the maniac layer as the owner of every all-in call, and no test ran both on after the flop. The preflop half was found on 2026-12-27 (`a-hand-count-stood-in-front-of-a-credibility-test-that-was-already-met.md`); its keeper stopped at the flop because postflop had not been looked at.
- Fix (default OFF), `holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall`: the very call the maniac call-down made stands at the all-in call price. Nothing else changes.
- The guard had a hole. The law of the order of prices read the `namedStep` sites of `HorseLogic.ts` only. Eighteen more rules run after the read-priced ones through `wagerStage`; neither the law nor the live counter saw them, and one had folded a read's call on the first day looked at (`omaha_facing_bet_ev`, PLO4 cash; it prices on the same bettor's record, so it is not a blind overturn). All of them are listed now, and none of the 38 steps, 18 stages and 42 counts is listed "unexamined" any more: each was read and carries a verdict.
- Known and not repaired here: `paired_board_fold` (Omaha) folds a read's call and reads nothing about the bettor; another lane worker holds the ruling. The fast window's switch-on count of 8 binds for re-raises (0.97 is met by 4 to 7 straight in every cell): taking it away is play and needs its own option.
- What is NOT fixed, said plainly: the option is OFF and ungraded; nothing changes in play until it passes its test.
- HARDENING. (a) The order-of-prices law covers steps and stages, refuses a rule without a verdict, and refuses "unexamined". (b) `opponent_read_price_changed_by_later_rule_seen` counts only a rule that reads nothing about the player and undoes the answer, in steps and in stages, so 0 can be asked of it. (c) The post-cutover audit fails when a counter that must read 0 fires after its options are on (`MUST_READ_ZERO_ONCE_ON`): it reads the switch rows, so no one has to arm it.
