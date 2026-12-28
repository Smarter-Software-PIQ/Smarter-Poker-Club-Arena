---
group: Heads-Up And Commitment (lead-28, 2026-12-27)
options: [omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine]
guards: [server/src/engine/anOmahaOutOfPositionCheckHoldsBelowThePushFoldLine.law.test.ts]
---

### The out-of-position check rules left an Omaha tournament hand at 14 big blinds, and held as they are they check a stack that cannot fold (bettor28, 2026-12-27)

Follow-up 1b of repair 1a (`omaha-tournament-rules-left-the-hand-at-14-big-blinds.md`).

- Symptom: in a 20 big blind heads-up Sit & Go a Horse that 4-bet aces before the flop bet 9-8-9 out of position with the bare pair and 13 big blinds behind an 18 big blind pot (hand 63577065), the bet the owner ruled a check on 2026-11-15. The rule that makes it a check (`omahaBareOverpairOopFlopCheck`, ON) had stood aside: the Horse had 14 big blinds or less left.
- Why it broke: the same line as repair 1a. `omahaTournamentExtensionSpot` asks the PREFLOP push/fold line on every street with the stack the Horse has left, and the out-of-position check rules (`HorseOmahaOopChecks.ts`, `scopeStreet`) ask it. Repair 1a moved only the rules that answer a decision facing a wager.
- Why it was not simply moved with them: held below the line as they are, the rules also check where the check has no purpose. On the audited hands 2 of the 11 bets that became checks were kings with 0.9 big blinds behind a 6 big blind pot (63553374) and kings with exactly half the pot behind (63549170): a free card for nothing. The rules were written for cash depths and carry no depth condition; above the line the question never arose.
- Which check missed it: `HorseOmahaStrategyInTournaments.test.ts` asserted only that every rule stands aside at the line; no test asked what a rule does to a stack that is short against the POT.
- Fix (default OFF): `omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine`. First to act after the flop the rules keep holding at 14 big blinds or less where the Horse's stack behind is MORE than half the pot (`omahaOutOfPositionCheckCashOnlyExcludes`, `OMAHA_OOP_CHECK_SHORT_MIN_STACK_TO_POT`). The half is not fitted: an all-in for S into a pot P after the check is priced at S / (P + 2S), which is 25% or better at half the pot or less, the price line under which the engine already refuses to fold by a fixed rule; no fold can follow such a check. A bet becomes a check; no bet, raise or all-in is added; facing a wager nothing changes.
- Not carried: the press bets (card impact, the street plan). Held below the line they ADD wagers (41 first-to-act changes on the audited hands, 56 added wagers in the 14-day heads-up set, king-high all in on A-A-A among them). They stay out of scope below the line, as repair 1a's third law holds.
- Guard: the law decides six recorded flop nodes through `HorseLogic.decide`: four with more than half the pot behind become checks on every seed, two at half the pot or less are the decision with the option off, the line is exact to one chip, and every node of repair 1a's fixture is unchanged.
- Gap (open): above the line the rules still have no depth condition; a 15 big blind stack behind a 40 big blind pot is still checked.
