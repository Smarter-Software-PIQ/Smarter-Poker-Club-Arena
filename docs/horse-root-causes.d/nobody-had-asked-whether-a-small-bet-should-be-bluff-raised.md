---
group: Postflop play, Hold'em (blockraise28, 2026-12-28)
options: [holdemTournamentSmallBetBluffRaiseIsPriced, holdemCashSmallBetBluffRaiseIsPriced]
guards:
  [
    server/src/engine/aSmallBetBluffRaiseIsPriced.law.test.ts,
    server/src/engine/aSmallBetBluffRaiseIsFast.law.test.ts,
  ]
---

### Nobody had asked whether a small bet should be raised as a bluff (two options built default OFF 2026-12-28 by PLO lead-28 worker blockraise28)

- Symptom: Dan, 2026-12-28: facing a small "blocker" bet in position on a board that favors them, Horses only called. Counted Sep 20 to Dec 17: 3,357 such answers heads-up (every game, bets to .35 pot), 444 raises, 34 with a hand under half of all holdings, 9 of those without a draw. Against people on boards the engine gives the Horse: 116 answers, 21 raises, no bluff.
- Cause (`HorseLogic.decidePostflop`): the raises that can be bluffs are fixed rolls, not prices, and each is shut in this spot. The semi-bluff raise needs equity of .33 and more; the scare-card raise is for the player out of position; the river blocker raise is held by `v64RiverRaiseNeedsTwoPair` but against a measured over-folder. No rule compares a raise with the call.
- How it came to be: the river line of 2026-10-31 was measured on `horse_hand_reviews`, which keeps only hands won or lost by 20 big blinds or more. A raise that everybody folds to wins a small pot and is missing from that table, so "called 35 of 37" overstates how often people call. Nobody measured a raise of a SMALL bet apart from others.
- What the people do: to an in-position raise of their bet of .10 to .35 pot on the flop or turn they folded 13 of 27 under .8 pot and 16 of 20 at .8 pot or more. On the river 8 of 16, in Omaha about at break-even: neither is built.
- Fix (default OFF): a priced raise beside the call. What it costs is stated first: people's fold share one error low, re-raises one error high, one card of equity when called.
- What the price says, plainly: a draw usually earns more by calling a small bet than by raising it, so the raise is rare until people's fold share is known better.
- HARDENING: the law holds the price against the call (a red arm drops it), the maniac stand-aside, the stack line, the range test and the quota; the fold table has a registered fit with no card in its pull; 4,096 deals are drawn here only and the measure answers every other reader byte for byte as before.
