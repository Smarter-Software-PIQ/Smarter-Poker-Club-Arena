---
group: Over-Folding In PLO
options: [omahaTurnCallAgainstAnAllInIsFinal]
guards:
  [
    server/src/engine/aTurnCallAgainstAnAllInIsFinal.law.test.ts,
    server/src/engine/aTurnCallAgainstAnAllInIsFinalIsFast.law.test.ts,
  ]
---

### omahaTurnCallAgainstAnAllInIsFinal (PLO lead-18 worker turn-gap, 2026-12-10)

- Symptom: on 2026-12-10 at 3:49 PM Chicago a Horse holding a nine-high diamond flush (A-T-9-8-6 on 8d 7s Ad Td) bet the turn, was check-raised all in by the most frequent PLO5 person and folded 285.75 bb into 579.75 bb (price 0.330). The facing-bet verdict's own trace (memory-ON replay of the live build, 3 seeds): value region = the raise cell 0.14 x 0.8 for his flop bet = the strongest 11.2% of holdings (on this board, the higher flushes: the Horse wins 0.117 against them), non-value share 0.224, equity against that range 0.301, then a realization factor of 0.85, so the win share counted was 0.256 and the call was -63.9 bb against a 17.3 bb margin. The bettor was all in: nobody could bet the river.
- Why and how: `omahaFacingBetEvSpot` (HorseOmahaFacingBetEv.ts) marks a call final (realization 1, no river-barrel caps) only on the river, when the Horse's call is its whole stack, or when almost nothing is left behind it. When every OTHER player still in the hand is all in, the Horse's call also ends the betting: the hand is dealt out and the equity is realised in full. That case was not final, so the turn call took the 0.85 / 0.92 realization (or the paired-turn 0.42 and unimproved 0.65 caps written for a bettor who can still barrel) against an opponent who could not bet again. The spot already knew (`bettorCanBarrelRiver` false); `final` did not read it. Every bettor, person or Horse, met the same discount.
- Fix (default OFF, PLO4/PLO5 cash, turn decisions): at the source. With the option on, `omahaFacingBetEvCount` builds the spot with `callEndsTheBettingIsFinal`, and the spot is final when it is the turn and `omahaNobodyCanBetAfterTheCall` holds (every other live player all in, a zero stack counts; somebody else in the hand). The spot carries `callEndsTheBetting: true` and the bettor cannot barrel. Nothing else in the price moves: value region, non-value share, field and margin are today's. Receipts `omaha_turn_all_in_call_final_priced` and `omaha_turn_all_in_call_final_changed` (the per-hand receipt; the counterfactual is the same spot not final, telemetry only).
- What it does not fix (measured in the same diagnosis, lane folder turn-gap): on that 3:49 PM hand the final price needs 0.350 and the model still gives 0.301, so the fold stands; against his own shown turn raises of the 14 days before (exact counts, his hand excluded) the Horse had 0.451 +/- 0.067 (n 56), against his 5 shown since Dec 8 7:35 PM 0.056, against Horse raisers 0.089: not a proven miss. The guard ledger's 0.90 was a hand-strength rank match against his turn bets and raises pooled, not an equity.
- Guard: `aTurnCallAgainstAnAllInIsFinal.law.test.ts` (the seat test; real turn nodes made all in for the bettor are final with the option and byte-identical without it, with realization 1 and the win share of the not-final verdict divided by its realization; another live player with chips keeps it not final; river and whole-stack calls unchanged; decide on/off identical wherever the seat test fails; every change carries its receipt) and `aTurnCallAgainstAnAllInIsFinalIsFast.law.test.ts`.
- Grade status: docs/horse-option-authority.d/omahaTurnCallAgainstAnAllInIsFinal.md.
