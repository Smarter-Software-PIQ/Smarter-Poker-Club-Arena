---
group: PLO6
options: [plo6ReadsItsOwnEquityScale]
guards:
  [
    aPlo6ValueBarKeepsItsShareOfPlo6Hands.law.test.ts,
    aPlo6ValueBarKeepsItsShareOfPlo6HandsIsFast.law.test.ts,
    aPlo6DecisionReadsNoPlo45Number.law.test.ts,
  ]
---

### PLO6's multiway value bars were set on Hold'em and PLO4 hands (sweepF, 2026-12-25)

- Symptom: against two to four opponents a PLO6 Horse bet hands for value that its own bar was written to check. A bar meant for the top 42.7% of hands let 46.7% of PLO6 hands through against three opponents.
- Why and how: on 2026-08-30 the bars were rightly moved from raw equity to "the same share of hands". The share was read off one table of 600 flops, Hold'em and PLO4 averaged, on the note that the two agree within a few points, so one table serves every game. Nobody dealt PLO6. Six-card hands run closer together, so the same share sits at a higher equity.
- Size: small. The bars move by 0.010 to 0.022. In 19,205 decisions of hands with a person 5 answers change repeatably, and postflop bets fall 1.7%.
- Fix: `plo6ReadsItsOwnEquityScale` (default OFF) reads `PLO6_EQUITY_SCALE`, dealt from PLO6 hands alone by a committed script. `multiwayValueBar` takes the scale of the game that has one; every other caller is unchanged.
- Guard: the law deals PLO6 hands again and holds the share in all nine cells, holds that heads-up and every other game stand still, and the number trace holds that `EQ_DECILES` is no longer read with the option on.
- Gap (open): not graded. Its changes are bets that become checks, and nothing in the lane may price those in PLO6 yet.
- Gap (open): PLO5 and PLO8 read the same Hold'em / PLO4 table; their own scale was not measured here.
