# 2026-12-17: The table confetti shower plays only for a win of 25 BB or more

Dan, verbatim: "CONFETTI SHOWER AFTER WINNING A HAND SHOULD ONLY PLAY WHEN THE USER WINS 25+ BB OR MORE. NOTHING LESS SHOULD TRIGGER THE CONFETTI SHOWER FOR AT THE CASH OR TOURNAMENT TABLES."

## Cause

`TablePage.tsx`'s `POT_WIN` handler started the confetti shower on every pot the hero was awarded, per the 2026-11-10 "every chop qualifies" rule, which `tests/hero-only-showdown-celebration.law.test.ts` pinned with "a small or rake-negative chop still starts confetti".

## Change

- `src/components/table/confettiThreshold.ts`: `CONFETTI_MIN_WIN_BB = 25` and `earnsConfettiShower(wonChips, bigBlind)`.
- `TablePage.tsx`: the shower starts only when the hero's award for the whole hand (every pot share summed via `heroHandOutcomeRef.potWon`, or this pot's share if larger) is at least 25 times the table's current big blind, and at most once per hand (`heroConfettiHandRef`). Cash tables and tournament levels use the same rule.
- Unchanged: the win sound, the hero's seat particles, the 50 BB screen shake and the big-win sound tier still play as before. Bad Beat Jackpot, Mystery Bounty and achievement confetti are separate celebrations and are not affected.

## Pins moved (same commit)

- `tests/hero-only-showdown-celebration.law.test.ts`: the small-chop confetti pin is replaced by 25 BB cases (below, exactly 25, cash and tournament, side pots summed, once per hand).
- `tests/e2e/support/heroCelebrationProof.ts`: 1 BB wins now expect the particle canvas only; a 25 BB win expects particles plus confetti.
