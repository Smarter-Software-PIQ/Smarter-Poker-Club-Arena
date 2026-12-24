---
group: Hold'em
options: [holdemTournamentBigBlindCallIsPricedAtEffectiveDepth]
guards:
  [
    aHoldemTournamentBigBlindCallIsPricedAtEffectiveDepth.law.test.ts,
    aPreflopDepthGateSaysWhoseStackItReads.law.test.ts,
  ]
---

### The big blind folded hands worth calling, because the depth gates read his own stack (lane lead-24 bbcall24, 2026-12-22)

- Symptom: Hold'em tournaments, big blind facing one small open at 25 bb effective or less, Dec 4-10: 14,979 folds of hands worth calling, +0.918 +/- 0.116 bb a fold (lane blindval24, no model: folds valued at what really played calls of the same depth and equity earned). Almost all Horse against Horse; a person was the raiser in 18.
- Cause, replayed through the real engine over all 169 hands (lane `bbcall24/cause.txt`): the same 11.5 bb effective pot after one 2.2 bb open is called with 0.0% of hands on 11.5 bb of his own and with 42.7% (early open) or 48.7% (button) on 40 bb of his own against an 11.5 bb raiser. Two lines of `HorsePreflop.ts`: (1) the jam-or-fold zone (own stack 12 bb or less, or a burnt own M up to 22 bb) also owns decisions that FACE a raise and has no call branch; (2) at 12-25 bb of his own the call bar is raised by 0.05.
- How it broke: the zone was written for the first-in question ("never open-limp off a push-fold stack"), where the own stack is the right number, and was then reused for facing a raise, where calling 1.2 bb into 4.7 commits nothing. A comment said jam or fold; no test ever compared the same effective pot at two own stacks.
- Exactness: at 12 bb or less of his own the two stacks agree in all but 44 decisions a week, so there the fault is the missing call, not the number read. At 12-25 bb the number itself is wrong: 97,083 first decisions a week facing one open have the two stacks on different sides of that gate (17,389 of them in the big blind).
- Fix (default OFF): `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` prices the big blind's fold at the effective depth on measured play and replaces it with the call, or at 12 bb or less with the all in where that is better. Only a fold is replaced.
- Guards: its law keeps the replay above as a test (off 0%, on over half the hands continue) and holds that no other answer changes; `aPreflopDepthGateSaysWhoseStackItReads.law.test.ts` registers every own-stack comparison in `HorsePreflop.ts` with the question it asks, so a new one cannot be added unseen.
- The same mistake elsewhere (open findings, in play today, listed with weekly counts in that law): the re-shove gates (16-26 bb wedge 97,628; 20 bb penalty and cap 77,300; 22 bb cap 85,782), the 25 bb late cold call 95,820, the pay-jump flat 89,466, the 40 bb 3-bet trim 58,410, the 50 bb call bar 34,589. The counts are decisions where the two stacks fall on different sides of the gate, not proven losses; the re-shove options (graded apart) price their nodes on the effective stack.
