---
group: Zero Bluffs And Random Bluffs In PLO
options: [horsePostflopValueIsPricedPerCaller]
guards: [aHorsePostflopValueIsPricedPerCaller.law.test.ts]
---

### horsePostflopValueIsPricedPerCaller

- Symptom: after stage 2b (`horsePostflopFlipsAreDecidedByConvergedEv`) the postflop flips with a person in the hand were still 39.7% of the unchanged engine's on its grade days (574 to 230 nodes, Dec 11 and Dec 12), and 206 of the 230 left (89.6%) were value sites: the lead, slowplay, third-barrel, dangered and dominated-flush checks, the block bet, thin value and the value raise, each still a fastRandom roll.
- Why and how: stage 2 (`horsePostflopIsPricedNeverRolled`) priced them and failed. Its diagnosis (lane record nocoin20d) found (1) the Horse's equity against ALL opponents put into a ONE-caller payoff (multiway it checked 40 of 63 hands at a mean equity of 0.422 against a fair share of 0.325); (2) the fold share from one model and the equity when called from another, so 27 of 130 verdicts implied more than 100% equity against the folding part; (3) the PLO source switched on `omahaValueRollIsPriced`, itself Evidence NOT MET; and the predicted equity was not recorded for every source, so it could not be checked against showdowns.
- Fix: horsePostflopValueIsPricedPerCaller (default OFF; a NEW option, it implies no other): ONE range model per opponent (holdings sampled on the board, weighted by strength and tilted to the engine's converged equity) gives both the folding part (the weakest share his measured fold share names) and the equity when he calls; the payoff sums over every set of callers; every size of the site's band is priced; the predicted equity when called and its source are recorded for every verdict (trace and per-hand receipt); no PLO price of `omahaValueRollIsPriced` is read.
- Guard: aHorsePostflopValueIsPricedPerCaller.law.test.ts, aHorsePostflopValueIsPricedPerCallerIsFast.law.test.ts.
- Gap (open): stage 3, every preflop draw. Still rolled postflop: the facing-bet semi-bluff raise tables, the V53 pressure raise, the PLO trap hashes (t1, t2, t3: card-keyed, the same on every seed) and general size jitter outside the priced sites. The one grade runs on hands from Dec 14 (job/grade.sh of the lane record nocoin2c).
