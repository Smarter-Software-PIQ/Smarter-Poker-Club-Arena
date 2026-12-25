# holdemPremiumPostflopBetIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261224152534_horse_option_register_priced_answer_stands_and_premium_postf`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/nlh28/BARS-PREMIUM.md`, sha256 `0f606b03120fc9a9f4dd995799a5153b10aad9fe3cc14f7a918d4d058f00d943`). Nothing here claims MET.

Built 2026-12-24 by lane lead-25 worker nlh28 from the audit of every hand of the new players (`newaudit-nlhcash/REPORT.md`: hand 56c8c151, a 152 bb river all-in over a priced check, lost; 81 postflop conversions). Root cause: `docs/horse-root-causes.d/the-premium-rule-bet-a-priced-check-with-no-price.md`.

## What It Does

No Limit Hold'em cash (table and Lightning), one board, flop, turn or river, nothing to call. The premium rule (`holdem_premium_aggression`, "QQ+ and AK are never played passively") turns the decision's check into a bet of half or two thirds of the pot, or all in when that bet is most of the stack, whenever the Horse holds an overpair of queens or better, a set or better made with them, or ace-king with top pair or better. It has no price.

With the option on that wager stands only where the engine's own price of that wager is above its price of the check on the same decision (`HorseLogic.holdemPremiumPostflopBetPrice`):

- two players live: the heads-up opening price (`HorseHoldemOpeningIsPriced.holdemOpeningPrice`) at the rule's own size. His fold comes from his own record of answers to a bet, shrunk to the equilibrium anchor; his range from his public line; the hands that call are the top of that range. EV(bet) = f P + (1 - f)(r eqCall (P + B + B') - B); EV(check) = r eqAll P.
- three or more players on the turn or river: the multiway opening price (`holdemMultiwayOpeningPrice`) at that size.
- no price: the decision's check stands. That is the rule's all-in conversion (the opening price reads his fold from his answers to a bet and takes the top of his range as callers; it is not a price of who calls a whole stack), three or more players on the flop, an all-in or empty opponent, an unreadable range.

The commit door does not make the unpriced wager on a check that left such a decision (`holdemPremiumPostflopCheckWasPriced`). The option never adds a bet, never changes a size, and never turns a bet the decision made itself into a check. Preflop (another lane's hold), tournaments and every other rule pass through. The deciding Horse's own cards and public state only; no identity; nothing drawn from the shared random stream. Off: identical.

## Prior anchor

- Baseline: the decision's own check, kept wherever the wager is not priced above it; the rule's wager as it is made today wherever it is.
- Population weight: none of its own. The price is the opening price's: with no record of the opponent, his fold is the bettor's break-even (the equilibrium anchor) with 20 pseudo-answers.
- Own record: the opponent's own answers to a bet (his river answers on the river), read as the opening price reads them.
- No unshown cards: public actions, stacks and the deciding Horse's own cards.

## Evidence

Not graded. Development reading (lane record `nlh28/out/premium-postflop.txt`, definitions hashed before it; the decisions that found the option, never grade evidence): 1,096 recorded conversions Dec 14-23 (999 hands, 294 Horses; 81 in hands with a person). The bet as played against the same hand checked down on the actual cards: -1.0 +/- 2.6 big blinds over all; all-in conversions -27.1 +/- 6.1 (n 76; by half -25.9 and -28.3); the turn first to act -11.5 +/- 6.8 (n 186); the river first to act -14.9 +/- 7.2 (n 62); the flop checked to +9.5 +/- 4.0 (n 260); flop sets +23.9 +/- 7.7 (n 34). The lane judge's model prices the bet above the check nearly everywhere, the all-ins included (+24.3), so it cannot see the loss.

Development rehearsal of the grade job on the same seen days (lane record `nlh28/out/premium-dev-rehearsal.txt`; each opponent's answers to a bet in the 72 hours before the decision installed as his record; never grade evidence). First build, which priced the all-in with the opening price: removed 144 of 1,138 at -15.1 +/- 5.5, kept 994 at +0.4 +/- 2.8, but the all-in conversions it kept still lost 22.6 +/- 8.9 (n 41). Lead ruling of 2026-12-24: the opening price is not a price of an all-in, so the all-in conversion is unpriced and the check stands. The rehearsal of this build is in the same file.

Not proven: that the price separates on unseen hands with each Horse's own memory (the rehearsal installs the floor's pooled 72-hour record). With no opponent record the price keeps every heads-up bet of the law's grid (the anchor fold is the break-even one). The grade measures the kept and the removed on the same decisions.

- Off status: booked 2027-01-01. nlh28/premium/RUN-GRADE.sh (bars nlh28/BARS-PREMIUM.md, hashed before the code): one build, one grade, on hands dealt from 2026-12-25; seven full days, 300 known-card conversions and 60 removed needed, else a later day.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded decisions of its window through the pinned build)

## Tests

`server/src/engine/aHoldemPremiumPostflopBetIsPriced.law.test.ts`.
