---
group: NLH Tournament Prize-Pressure Cost (icm24, 2026-12-21)
options: [holdemTournamentIcmClocksAreSharedPerTable]
guards: [server/src/engine/aHoldemTournamentIcmClocksAreSharedPerTableIsFast.law.test.ts]
---

### holdemTournamentIcmClocksAreSharedPerTable

- Symptom: big-field tournament decisions slow (Phase 7 prize pressure 13.2 ms per decision live Dec 21 against 8.8 ms Dec 20; up to 62% of full-table preflop decisions over 50 ms in the 818-entrant event, which skips the shadow stage).
- Why and how: every Monte Carlo clock population was seeded with the deciding seat's index, so at one table in one hand, with nothing at another table changed, each deciding Horse built its own population for the Phase 7 utility and another for the icmRisk premium (profile, 60,185 real decisions Dec 19-21: 8.4 and 7.6 builds per hand, one per deciding seat; about 240,000 clock draws each above 200 left). The cost is per seat, not per table, so it grew with the number of deciding Horses and with the field until the trial cap. Full record, with why the two earlier caches failed: docs/horse-root-causes.d/tournament-prize-pressure-cost-grew-with-the-field.md.
- Fix (default OFF, decision-changing within Monte Carlo noise, so an option and not a speed change): one table-shared population per table field snapshot for Phase 7, one all-player population per field size for the premium; trial rule, caps, the exact path and the 60-player bluff limit unchanged.
- Guard: the law above (one build per reader per hand; same answers in any order and cache state; no threshold moved; reference scope outside the engine; cost at most 0.8).
- Gaps: graded once from 2026-12-23; never switch it to shadow (its shadow re-decision rebuilds in the 16-entry shadow cache).
