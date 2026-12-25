---
group: Process Defects
options: [horsePreflopIsPricedNeverRolled]
guards:
  [
    server/src/engine/aHorsePreflopPricedPloThreeBetIsPricedOnlyWhereRead.law.test.ts,
    server/src/engine/aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts,
  ]
---

### The Priced-Preflop Frame Priced The PLO 3-Bet Nobody Read (lead-26 nlh31, 2026-12-25)

- Symptom: `horsePreflopIsPricedNeverRolled` (off) cost 3.9 to 4.2 times the option-off preflop decision once its cost law measured until settled, over its limit of 4; its grade of 2026-12-16 failed the cost bar 2 runs of 5. A scorer skip on 2026-12-24 took it to about 3.1. Nobody had asked why an option that reads a few tables cost three decisions.
- Measured (CPU profile of the 320 recorded preflop decisions, option on, main 5311c1e01f8): 57% of the time was the seeded Omaha equity sampler, and 55% of the whole came from one caller, the frame builder (`ppnrCtxFor` in HorseLogic.ts) pricing the PLO elite 3-bet. By game: Hold'em 1.05 times off, PLO4 2.8, PLO5 4.0. The median decision gained 0.02 ms; the cost was the Omaha decisions facing a raise, about a millisecond each.
- Why and how it got there. The price needs two things HorseLogic owns (the node and the pot-limit raise), and the site that uses it is in HorsePreflop, which is handed a finished frame. So the build of 2026-12-13 worked the price out in HorseLogic while building the frame and handed over the answer ("computed in HorseLogic"). The frame is built before the policy runs, for every preflop decision in scope; the one site that reads the price (the elite 3-bet mix) is reached only by an Omaha elite class facing a raise. Every other Omaha decision facing a raise paid two equities of 400 samples each for an answer nothing read. The cost law could not see it: its limit of 4 was set from the first measurement of this same code (3.5 to 3.8), so the waste was inside the limit from the day it was written. The profile of 2026-12-24 then mended the hottest function (the showdown scorer), which made each unread price cheaper and left the reason it was asked for untouched.
- Fix (the cause, not a wider limit): the frame hands the site a price that is worked out on its first read and kept (`makePpnrCtx`); its inputs, the node and the pot-limit raise, are fixed when the frame is built, so the answer is the one the old code computed. The site asks the owner's cap first (two comparisons) and the price only if the cap holds. The sampler is seeded by the Horse's own cards and draws from its own generator, so when it runs has no effect on any other draw.
- No decision changes: old engine (main 5311c1e01f8) against new with the option on, the 200 recorded Omaha preflop decisions each on 5,000 dealt hands (half of them holding aces or kings), 1,000,000 decisions, 97,722 of them reaching the elite 3-bet site: 0 differences in action, amount or receipts. The full replay against main (34,254 decisions): 0 differences with the production switches, and 0 with this option on.
- Cost after: 1.22 and 1.23 settled (telemetry off, on); Hold'em 1.06, PLO4 1.31, PLO5 1.20.
- Guard: `aHorsePreflopPricedPloThreeBetIsPricedOnlyWhereRead.law.test.ts` (building the frame prices nothing; a size or another mix prices nothing; three reads price once; fails on the old code, whose frame took a finished answer). The cost law's limit moves from 4 to 2: the old code (3.0 to 3.2) does not meet it, and the same decisions with real work added still must fail.
- The class, for the next cost law: a limit taken from the first measurement of new code accepts whatever waste that code holds. Profile by caller before the limit is written, and write the limit as what the option's own work should cost.
- Gap (open): the option stays off and dead (its one grade also failed G4, G6 and G7; its authority file says what a successor needs). The two sister options (`horseBluffIsPricedNeverRolled`, `horsePostflopIsPricedNeverRolled`) were not profiled by caller here.
