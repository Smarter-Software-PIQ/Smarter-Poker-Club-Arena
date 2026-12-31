# The jackpot judges the hand that was dealt

The engine half of #6738, rebuilt on today's main. Its database half (the Mini
winners list naming the two players the right way round) ships separately.

## What happened

- A bomb pot can deal a different game from its table. The Bad Beat Jackpot read
  the table's game, so a hold'em bomb pot on an Omaha table was judged by the
  Omaha rule, and a hand where neither player's own cards played could take the
  main jackpot.
- On an all-in run more than once, everyone paid on any run counted as a winner.
  A player who lost the first run with a qualifying hand and won the second was
  never considered, although the published rule is that the first run decides.
- On a split pot, one of the winners was recorded as the near miss.
- A near miss on a Lightning table was never recorded.

## Why it broke

The jackpot step read the table's settings and the whole hand's winner list
because both were at hand. Neither is what the published rule names: the cards
dealt, and the first run.

## Who is paid what now

Nothing about the amounts, shares, qualifying hands or fees changes. A hand is
judged by the game it was dealt as. On a multiple-run hand the first run's losing
qualifying hand and its winner are the two paid players. No past payout is
changed or taken back.

## What stops it returning

`server/src/config/theJackpotJudgesTheHandThatWasDealt.law.test.ts` uses hands
from the real evaluator for each case, and
`server/src/lightning/aLightningNearMissIsWrittenDown.test.ts` covers Lightning.
