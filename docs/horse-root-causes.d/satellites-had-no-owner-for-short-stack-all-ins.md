---
group: NLH Tournament Short Stacks (shortstack24, 2026-12-21)
options: [satelliteShortStackAllInIsPricedOnSeatProbability]
guards:
  [
    server/src/engine/aSatelliteShortStackAllInIsPricedOnSeatProbability.law.test.ts,
    server/src/engine/everyTournamentFormatHasAShortStackPricer.law.test.ts,
  ]
---

### Satellites had no owner for the short stack's all-ins (satshort24, 2026-12-21)

Found 2026-12-21 by the independent check of the short-stack prize option (lane `shortverify24/REPORT.md`): satellites made 601 of the platform's 973 short bubble shoves (62%) and nothing that was on priced them.

- Symptom: with six busts or fewer to go, a Horse that had a seat by folding lost 0.087 +/- 0.006 of a seat per open shove at 15 bb or less (n 1,166) and 0.060 +/- 0.005 per call of an all-in (n 1,159), and it shoved more the closer the seats came (14.8% of first-in spots with seven or more to go, 23.9% on the bubble).
- Why it broke: the open jam and the call of a lone jam answer from chip push/fold tables. Each prize reader added since then opens with `t.satellite === true` and stands aside, on the ground that satellites have "their own seat-equity handling". That handling was V37, a set of thresholds the chart paths answer ahead of, and its successors were graded NOT MET and left off. A stand-aside named no owner, so each option was right about its own scope and the format was left with none.
- Why the earlier satellite options failed: they priced a finishing order drawn at random (2,000 draws) on the stacks above a blind runway. The draws cost the time bars (p99 2.71 to 10.8 against 3), capped the field at 60 and hid small differences in noise; a stack under the runway was worth nothing, so a stack that had to gamble was told to fold (6 of 20) or was left out; and the price of a jam used chip-equilibrium callers, who call 25% where the players at these tables call 39%.
- How it hid: the short-stack measurement of the same day left satellites out on purpose, and no test asked who owns a format that an option leaves.
- Fix: satelliteShortStackAllInIsPricedOnSeatProbability (default OFF, graded once): the chance of a seat in closed form, fitted on real seat results, with the measured answers to a jam. A jammer whose bet covers the Horse keeps his uncalled chips when he loses (the older frame counted him busted).
- Found while building, each now a law case: the first draft counted each seat's turn to post from the button, one seat wrong whenever the small blind is dead (292 of 17,769 satellite hands, 1.6%), and so did the fit sample and the measuring simulator (all now read the posted blinds, the option through `nextHandForcedBets`); it read a flat caller as the raiser when his seat came first; and a call whose price settled early skipped the 0.005 margin, so big stacks folded calls that could not cost them a seat (one bar read on seen hands: 33% kept, 100% after).
- Guard: the option's law moves every input the price needs and fails if one stops mattering, and holds the fitted numbers to the bottom of the loss on the committed real results. `everyTournamentFormatHasAShortStackPricer.law.test.ts` holds `docs/horse-tournament-short-stack-pricers.json` to the formats in the source: a new format, or an option that leaves one, cannot land without naming who prices the short stack's all-ins there or the measured reason nobody does.
- Gap (open): re-shoves over a re-raise lose 0.068 +/- 0.019 of a seat (n 135) and are not priced (no measured answers); postflop calls with a seat by folding and four to six busts to go read -0.157 +/- 0.039 (n 40), one cell of many; first-in folds were measured on re-dealt cards, because folded Horses' cards are not in the facts table.
- Gap (open): the answers to a jam were measured on Horses that over-call. Once the option is on they call less, so the table must be refitted (`satellite-seat-price`).
- Gap (open): before entry closes a satellite has no trusted context (known since Dec 10); this option does not act there.
