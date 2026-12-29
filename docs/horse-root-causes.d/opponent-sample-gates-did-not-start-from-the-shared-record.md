---
group: Shared memory Hand-1 consumers (2026-12-28)
options: [opponentSampleGatesStartFromHisSharedRecord]
guards:
  [
    server/src/engine/opponentSampleGatesStartFromHisSharedRecord.law.test.ts,
    server/src/engine/opponentSampleGatesStartFromHisSharedRecordIsFast.law.test.ts,
    server/src/engine/anOpponentReadStartsFromHisSharedRecord.law.test.ts,
    server/src/services/theSharedRecordIsKeptWheneverTheStoreRuns.law.test.ts,
  ]
---

### Opponent sample gates did not start from the shared record (built default OFF 2026-12-28)

- Symptom: after the shared opponent record store (#14821, #14844), backfill (#14855), verification (#14846, #14854, #14857, #14860), and pure three-level arithmetic `HorseOpponentSharedRead.ts` (#14826) landed on `main`, `OPPONENT_RECORD_CONSUMERS` in `server/src/services/OpponentHudStore.ts` still contained only two retired NOT-MET options (`opponentRecordIsOnePerPlayer` and `opponentWagerFrequencyPricesTheCall`). Consequently, `{opponentRecord}` was attached to 0% of live decisions, `decisionRecordOf()` and `decisionRecordPfOf()` returned `undefined` on every live hand, and `HorseOpponentSharedRead.ts` had 0 production callers.
- Cause: the first sample-gate floor-removal PR (`opponentReadIsNotWithheldOnAHandCount`, #14825) intentionally shipped without the shared-record leg (DECL-USE-ii Amendment 3), leaving no live-switchable consumer registered in `OPPONENT_RECORD_CONSUMERS` to wire `HorseOpponentSharedRead` + `decisionRecordOf`/`decisionRecordPfOf` into `HorseMind.opponentRead`.
- Fix (default OFF), `opponentSampleGatesStartFromHisSharedRecord`: registered in `OPPONENT_RECORD_CONSUMERS` so `{opponentRecord}` is delivered on PLO4/PLO5/NLH (cash and tournament) decisions from Hand #1 when active; wires `HorseOpponentSharedRead` (`sharedLevelFromRecord`, `sharedLevelFromCounts`, `sharedPriorOf`, `sharedRateRead`, `sharedRateBeyond`, `SHARED_RECORD_DRIFT`) with `decisionRecordOf` and `decisionRecordPfOf` into `withManiacPosteriorGate` (Hold'em maniac sample gate) and `presumedAggressorRead` / `neutralUnknownRead` (Omaha presumption disproof), removing the raw 15-hand and 8-opportunity floors in favour of the 0.90 three-level posterior test from Hand #1.
- What is NOT fixed, said plainly: the option ships default OFF and ungraded; nothing changes in live play until shadow validation and grading pass. Six-card Omaha (`OPPONENT_RECORD_SIX_CARD_CONSUMERS`) remains empty pending its own option and law amendment.
- HARDENING: `opponentSampleGatesStartFromHisSharedRecord.law.test.ts` proves zero change when off, Hand-1 engagement and protection from real `applyRecordHand -> opponentRecordRead` packets and `decisionRecordPfOf` fallback when on, and `OPPONENT_RECORD_CONSUMERS` delivery; `opponentSampleGatesStartFromHisSharedRecordIsFast.law.test.ts` pins on/off relative cost under 1.5x.
