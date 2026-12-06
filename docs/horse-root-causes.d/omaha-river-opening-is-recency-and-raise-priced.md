---
group: Opponent Records
options: [omahaRiverOpeningIsRecencyAndRaisePriced]
guards:
  [
    anOmahaRecencyAdaptationIsFast.law.test.ts,
    anOmahaRecencyAdaptationIsPriced.law.test.ts,
    server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts,
  ]
---

### omahaRiverOpeningIsRecencyAndRaisePriced (horse-recency, 2026-12-06, ships dark)

- Symptom: `HorseOmahaRiverOpeningBet` read undecayed lifetime river fold counts (`lc`) and omitted the opponent's river raise-facing-bet rate (`r.rBet.hu`), making river opening bluffs blind to live-session fold shifts and elevated river check-raise frequencies.
- Why and how it got there: `HorseOmahaRiverOpeningBet.ts` read only `HorseMind.omahaStrongHandCheckRecordsOf` (lifetime `lc`) and assumed calls/raises shared one 2-outcome formula without using already-shipped `eff`, `ss.st`, or `eff['r.rBet.hu']`. Class K5.
- Fix: additive `hudRecentFirstWagerFoldRecord`, `hudSessionFirstWagerFoldRecord` (deterministic from `actionHistory` timestamps within `HUD_SESSION_GAP_MS`), and `hudRecentRiverRaiseRecord` plumbed through `OmahaTurn4bHudProviders.ts` -> `HorseOmahaLifetimeHudAdapter.ts` -> `HorseMind.omahaRecentRiverOpeningRecordsOf`, feeding `omahaRiverOpeningBlendFoldRecord` and `omahaRiverOpeningRaiseBack` (anchored on production people-only rates PLO4 0.0889 / PLO5 0.0689, `k = 40`) in `HorseOmahaRiverOpeningBet.ts`. Default OFF, Evidence NOT MET: strictly causal Nov 17-Dec 5 replay showed `raiseBack.se * B` margin inflation + session fold tightening cancelled 18 real river bets where the opponent actually folded 15 times (83.3%) and raised 0 times, so the option remains strictly OFF pending recalibration.
- Guard: `anOmahaRecencyAdaptationIsPriced.law.test.ts`, `anOmahaRecencyAdaptationIsFast.law.test.ts` (ratio 0.98-1.00, limit 4), `server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts`.
- Gaps: `raiseBack.se` margin term is over-conservative on real river bluffs and must be recalibrated before any live switch-on attempt.
