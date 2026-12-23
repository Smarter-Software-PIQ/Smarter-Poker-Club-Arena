---
group: Tournament Betting
options: [holdemTournamentAggressionIsPriced]
guards: [aMultiwayBettingBarNeverRisesWithOpponents.law.test.ts]
---

### A multiway low-stack bet kept a heads-up bar

- Symptom: in tournament pots with three or more players, nobody having bet the turn, Horses holding one pair with at most 1.5 pots behind checked too often (28 checks in the week to Dec 21; bet minus check about +0.4 pot, LIKELY only).
- Why and how: on 2026-08-30 every value bar was moved to the opponent-count scale (`multiwayValueBar`), because equity against the whole field falls as players are added. On 2026-10-25 `v58_low_spr_stack_off` was added with a raw `0.45 + mw * 0.5`, which rises. No test read the source for raw bars. The bar is only part of the symptom: in 23 of 25 of those checks another player was already all in, so the decision is about a side pot, which no rule there prices. Replayed on hands already seen with the bar put on the shared scale and nothing else changed, those 25 checks become bets 39% of the time instead of 9% (the option: 5%); over all 620 multiway flop and turn spots it moves, bets really made there were worth +0.11 +/- 0.09 pot more than checks, which proves nothing yet.
- Fix: none switched. `holdemTournamentAggressionIsPriced` replaces the bar but does not repair it (its authority file, reading of 2026-12-22).
- Guard: `server/src/engine/aMultiwayBettingBarNeverRisesWithOpponents.law.test.ts` counts every raw opponent-count bar; a new one fails.
- Gap (open): one successor, NLH tournaments, flop, turn and river, nothing to call, one or more opponents, every stack depth. (1) Price check and each legal size over every set of callers among the players who can still act; a player already all in never folds and contests only the pot he is in; every caller's chips count. (2) Each player's answer is people's measured tournament answer for the street, size, line and stack depth, moved by his own record. (3) Equity is against the hands that call, on one fixed sample. (4) Results are valued as prize and bounty money by the exact model, not a loss multiplier. (5) A hand that loses to the calling hands bets only in a qualified spot: the price clears the check by its own error and the Horse holds a blocker, has the range advantage, or meets a fold rate whose lower bound pays. (6) The answer is final and draws nothing: the c-bet, semi-bluff, pure-bluff, thin-value, lead, plan, continuation, give-up and solver-mix rolls are not reached.
- Gap (open): the river thin-value frequency compares equity with a raw `0.62 + mw` in multiway pots (the law's named exception).
