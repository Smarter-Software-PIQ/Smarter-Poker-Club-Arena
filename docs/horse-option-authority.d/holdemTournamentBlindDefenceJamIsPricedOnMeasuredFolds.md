# holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261211180912_horse_option_register_holdem_tournament_blind_defence_measur`. **Evidence NOT MET**: built 2026-12-11, not yet graded (the one pre-registered grade is recorded below when it has run). This file does not switch anything on.

Built 2026-12-11 by PLO lead-19 worker bd3 (branch `agent/plo-lead19/bd3`), the successor of `holdemTournamentBlindDefenceIsRobustlyPriced` (whose code is unchanged and stays its record; with `holdemTournamentBlindDefenceIsPriced` on, that option owns the node).

## What It Does

Same node as its predecessor: three or more dealt, the Horse a blind facing the first, non-all-in raise, nobody else in, effective <= 25 big blinds, preflop, not All-In-Or-Fold (`HorseHoldemTournamentRaiseDefenceWiring.robustAnswer`).

- The robust rule is unchanged (`HorseHoldemTournamentBlindDefenceRobust.ts`): fold, call and all in priced under three models; the decision the engine makes with the option off is replaced only by the action whose least gain is largest and at least 0.10 big blinds.
- Added (`HorseHoldemTournamentBlindDefenceMeasuredJam.ts`): where that rule turns a fold into a call, the all in is priced once more with the v1 price on the opener's measured fold to a blind's all-in re-raise, read by his players behind when he opened and the price the jam lays him (`HorseHoldemTournamentOpenerFoldToJam.data.ts`). The call becomes the all in only where that price puts the all in at least 0.10 big blinds above the call and every model (the robust three and this one) puts it at least 0.10 big blinds above folding. A cell the table refuses keeps the call. No random draw.

## Prior anchor

- Baseline: the no-record prior is the solved chip-EV equilibrium of the spot (`HorseHoldemTournamentRaiseDefenceSolved.data.ts`): the robust rule's model m2 is the solution's own opponent with no population or record input, and both the call and the added all in must beat the option-off decision by `ROBUST_MARGIN_BB` under that model, so no population or record read can by itself move a decision away from what the equilibrium opponent supports.
- Population weight: the measured fold table chooses only between two changes the equilibrium already admits (the call and the all in, each at least 0.10 big blinds above folding under m2). In the robust rule itself the population enters as in the predecessor (m1: trust min(0.25, n / (n + 4000)), halved when the population folds more than Nash; m3 a veto only). The measured openers fold LESS than the equilibrium opener at cheap prices (under 15% at a price below 0.34), the unexploitable side: the table removes all ins there, it does not add them.
- Own record: the opener's own fold-to-3-bet record scales the measured fold where his read is engaged (`HorseOpponentExploit`, the caller's `foldScale`), and his own first-in raise share scales his range, as in the v1 price; in m1 his record moves his fold and width with weight n / (n + 20).
- No unshown cards: the fold table is fitted from public actions and amounts only (`server/scripts/holdem-tournament-opener-fold-to-jam-fit/opener-fold-to-jam-export.sql` reads no hole card); equities come from the fixed 169 x 169 class table and the deciding Horse's own cards.

## Replay

- Replay: NOT RUN (built 2026-12-11; the pre-registered grade has not run yet)

## Tests

`server/src/engine/aHoldemTournamentBlindDefenceJamIsPricedOnMeasuredFolds.law.test.ts`: the table's shape and reading, the pure rule, registration, off is off, the only difference from the predecessor is a fold turned into a call turned into the all in by the rule, no random draw, a non-all-in raise is never replaced, the all-in call price is untouched, `holdemTournamentBlindDefenceIsPriced` on owns the node, cost.
