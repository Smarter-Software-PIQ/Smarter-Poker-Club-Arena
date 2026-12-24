---
group: NLH Tournament Short Stacks (firstin24, 2026-12-22)
options:
  [
    holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen,
    holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen,
  ]
guards: [server/src/engine/aShortStackFirstInPricesAllThree.law.test.ts]
---

### A short stack first in never priced the small open: "no shove" meant fold, and a shove never met the open (firstin24, 2026-12-22)

Found 2026-12-22 by a read of a week of tournament hands (lane `trnpre24/REPORT.md`), then measured again with other code on all 376,161 No Limit Hold'em tournament hands of Dec 14-21.

- Symptom 1: folds at 10-25 bb of hands that other Horses open in the same seat, depth and cover; the open earned 0.75 +/- 0.04 bb over folding (10,749 folds). From under the gun to the hijack that rests on matched opens only and is not proven until the grade.
- Symptom 2: a Horse covering everyone behind shoved weak hands into 10-20 bb stacks; the open earned 1.02 +/- 0.10 bb more (1,543 shoves).
- Why 1: `HorseLogic` Case A asks the push/fold chart, which knows two actions. Where the chart does not shove it returned the fold at once, before the opening bars; above the chart the bars are fixed numbers. No line held the three values side by side.
- Why 2: the chart is read at the Horse's OWN depth and also for a deep Horse facing short stacks, and `HorseTournamentShoveDiscipline` only caps a shove by seat; neither asks what the small open is worth.
- Not a cause: the 12 bb seat cap. The first read blamed it for 147 of 163 flagged opens. With the class held fixed the cap costs +0.10 +/- 0.06 bb: the flagged sum was one-sided (it added up only the hands where a price said so, and early-seat shoves at 12-15 bb, never played, were extrapolated).
- How it hid: every law of the chart checked the shove against the fold. Nothing listed the third action as missing.
- Fix: `HorseLogic.firstInShortStackRead` prices fold, small open and shove on one scale from really played hands, or names the reason; the two options read it at the finished answer.
- Guard: the law fails if any first-in short-stack spot has neither three prices nor a reason from the closed list, if a change is made inside the prices' own error, or where the action was never played.
- Guard on the table: its fit is in the repository (`holdem-first-in-short-stack` in `scripts/ops/horse-measured-table-fits.mjs`), 10,155 of 10,155 cells reproduced on the original window, and the drift read can refit it.
- Rule for a read of leaks: a group mean with its error, both directions, never the sum of the flagged hands.
- Gap (open): 66-99 and better at 12-13 bb under the gun to the hijack earn about 0.9 +/- 0.14 bb more as a shove just under the cap than as an open just over it. The cap is the owner's ruling and no shove is played above it: not built, reported.
- Gap (open): within 2% of the money neither option acts. There the covering shove was right (-1.35 +/- 0.50 for the open, n 18).
