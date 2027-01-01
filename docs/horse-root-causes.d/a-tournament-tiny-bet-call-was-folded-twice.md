---
group: Heads-Up And Commitment (lead-28, 2026-12-27)
options: [tokenCallPrice]
guards: [server/src/engine/aTournamentTinyBetCallIsNotFolded.law.test.ts]
---

### A tournament call at a token price was folded by two rules (tinybet28, 2026-12-27)

Owner, 2026-12-27 5:36 PM Chicago: "THIS SHOULD NEVER EVER EVER EVER EVER HAPPEN HORSE JUST FOLDED TO A 1/10 POT SIZED RIVER BET".

- Symptom: hand 63596051, heads-up PLO4 Sit & Go, blinds 25/50, board 2h 3s 7c 9c 5c. The opponent bet 60 into 584 on the river; the Horse (one pair of sevens, 728 behind) folded. Its decision record: branch `f.committed_fold`, estimate 0.15, price 0.0852, required 0.1552.
- Why it broke, first rule: the committed bar (`HorseLogic.ts`, `requiredAtFullPremium`) is the price plus absolute premiums. Here they were the flat 0.02 and `scare21` 0.05 (a third club the Horse does not beat); `commit20` was 0 (heads-up, winner-take-all, no tournament risk). Those premiums are sized for a stack-off. `tokenCallRequiredEquity` (PLO6-AUDIT-010, 2026-11-12) already shrinks them below a price of 0.15, but `tokenCallPriceApplies` refused every tournament: not by a ruling, by caution ("a tournament call carries payout utility ... none of them is in the evidence"). The node was "committed" only because the stack-to-pot ratio was under 1.2.
- Why it broke, second rule: the facing-bet value rule (`omahaFacingBetEv`, on, in scope in Omaha tournaments) priced the same call at a 4.4% win against the 8.5% price and folds it even when the bar is cleared (replayed on main: the bar calls on 2 of 3 draws, the value rule folds all 3). Its size buckets are under 40%, 40 to 70%, 70 to 110% and over: a bet of 10% of the pot is priced like one of 39%, as 87% value from the strongest 41% of holdings. Hand 63556083 is the same fold with the bar cleared (estimate 28%, price 7.8%).
- Which check missed it: the token-price tests are cash fixtures only; no test put a token price in a tournament, and none asked what the value rule does to a call the token-price bar made. The decision record's "call is best, +45.6 chips" is record-only (estimate times final pot, less the call): the tournament-utility node retained the reference decision and never decides.
- Fix (plain repair, lead-28 ruling of 2026-12-27; no new option, no new number): `tokenCallPriceAppliesInTournament` (`HorseTokenCallPrice.ts`): an Omaha high tournament on one ordinary board, no bomb pot, a price under `TOKEN_CALL_PRICE` and a call under `TOKEN_CALL_PRICE` of the stack (an all-in call or 15% of the stack or more keeps every premium). There (1) the bar uses the existing curve with the survival share of `commit20` (the tournament risk) charged whole, and (2) `omahaFacingBetEvRule` returns the bar's call instead of the value rule's fold. Fold to call only; the counted river call under 1% stays cash-only (it can replace a raise). Cash is untouched until its test windows are read.
- Guard: the law decides the two recorded nodes through `HorseLogic.decide`: both are calls on every seed and folds with the rule off; the same call for a fifth of the stack is decided as before; the scope and the survival share are pinned.
- Gap (open): the value rule's size bucket for bets under 15% of the pot needs its own measured value share (follow-up, its own evidence); until then this repair only stops it overruling the bar in tournaments.
- Gap (open): the same value-rule fold exists in Omaha cash (hand 63190585, Dec 22, 164 big blind pot, price 3.6%).
- Gap (open): Hold'em has no token-price rule at all, cash or tournament (hands 63180607 and 63209247 folded 158 and 258 big blind pots at prices under 0.4%).
