# holdemTournamentSmallBetBluffRaiseIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-28 by PLO/NLH lane worker blockraise28 on lead-28's rulings.

## The Owner's Order It Rests On (verbatim)

- 2026-12-28 10:14 AM Central: "YOU ALSO NEED TO INCORPORATE THE SMALL BET BLUFF RAISE, WHEN A SMALL "BLOCKER BET" IS USED, WHEN THE BOARD FAVORS THE HORSES RANGE IN POSITION, IT SHOULD BE RAISING SOME OF THESE HANDS AS A BLUFF, NOT JUST ALWAYS CALLING..."

## Why

Counted Sep 20 to Dec 17 2026 on hands with a person: on boards the engine's range measure gives the Horse, it answered 116 small bets of people heads-up in position with 70 calls, 25 folds and 21 raises. None of the raises was a bluff. Root cause: `docs/horse-root-causes.d/nobody-had-asked-whether-a-small-bet-should-be-bluff-raised.md`.

## What It Does

No-limit hold'em tournaments, one board, no bomb pot, flop and turn, two players in the hand, the Horse last to act, facing the street's first bet of .10 to .35 of the pot (`HorseLogic.holdemSmallBetBluffRaise`, `HorseHoldemSmallBetBluffRaise.ts`, step `holdem_small_bet_bluff_raise`). A fold or a call with a hand under half of all holdings becomes a raise of .5, .65, .8 or 1 pot when all of these hold:

- the raise prices above the fold and the call by 4% of the pot. His fold share is people's measured share for that size, one error low, moved by his own record and by the Horse's cards. Being called is worth one more card and nothing later. A re-raise loses the whole raise, its share taken one error high. The call is priced at its full equity;
- it puts in under 40% of the shorter stack; an all-in is never offered (people's answers to all-ins of half the pot or more: 9);
- the public ranges favor the Horse by more than the measure's error at 4,096 deals (128 for every other reader, unchanged);
- it is among the bluffs the Horse's value raises carry at that size, best draws first.

Where a pay jump is live every chip lost weighs the Horse's bubble factor, read once at the largest risk offered. A bounty or mystery-bounty event, a satellite inside its pay jump, a pay jump without stacks and payouts, and a pay jump on a field too large to price stand aside.

Never a fold made, never a value raise touched, never the river (people folded 8 of 16 there to a raise of .8 pot or more, under break-even), never Omaha (the owner's ruling of 2026-11-15 stands). No random draw, no name, no person/Horse label, no unshown card.

## The Owner's Ruling Of 2026-10-22

"IF A PLAYER IS MOVING ALL IN ON EVERY HAND ... NOT RAISE A HAND WITH THE INTENTION OF FOLDING" is about that player. Against a bettor the engine reads as a maniac the option returns the decision unchanged. Against everyone, the stack line and the price of the re-raise keep the raise from throwing away a hand that should have called.

Receipts: `holdem_tournament_small_bet_bluff_raise_made` (per hand, before and after), and `holdem_small_bet_raise_priced_out`, `_board_not_ours`, `_beyond_value_share`, `_maniac_stands_aside`, `_payout_unpriced`, `_unpriced` (counters).

## Prior anchor

- Baseline: people's answers to in-position raises of their small first bets (`HorseHoldemSmallBetRaiseAnswer.json`, 47 answers by 32 people, no Horse answer), one standard error low.
- Population weight: 14 answers, the weight `HOLDEM_EMPIRICAL_STREET_FOLD_TO_RAISE` uses.
- Own record: his lifetime count of folding to a raise of his own bet on that street (`f.fRaise`, `t.fRaise`), from his first answer.
- No unshown cards: the fit's pull selects no hole cards, and at a decision the option reads only public actions, public stacks, the board and the deciding Horse's own two cards.

## Evidence

Not graded. The fold curve and the size effect were found on the same hands: they prove nothing until fresh hands agree.

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run. A first count on seen hands of Nov 10 to Dec 17, each Horse with its own record, placed 201 of 827 recorded spots: 1 of them changes, a tournament call that becomes a raise; the price stops 36 others, the range test 12. 559 spots were not placed because of how my job file wrote the cards, 67 are bounty events without figures.)

## Tests

`server/src/engine/aSmallBetBluffRaiseIsPriced.law.test.ts`, `server/src/engine/aSmallBetBluffRaiseIsFast.law.test.ts`.

## Off Status

- Off status: needs a test. Built 2026-12-28; the bars (lane record `plo-lead16-01BNteGa/blockraise28`) are read at fixed counts of people's fresh replies, never on the hands the curve was fitted on.
