---
group: Shared memory Hand-1 consumers (2026-12-28)
options: [plo6OpponentRecordStartsFromHisSharedRecord]
guards:
  [
    server/src/engine/plo6OpponentRecordStartsFromHisSharedRecord.law.test.ts,
    server/src/engine/plo6OpponentRecordStartsFromHisSharedRecordIsFast.law.test.ts,
    server/src/services/aSixCardOmahaDecisionCarriesTheSharedRecord.law.test.ts,
    server/src/services/theLifetimeStoreKeepsSixCardOmaha.law.test.ts,
    server/src/services/theRecordReachesEveryGameAndFormat.law.test.ts,
  ]
---

### Six-card Omaha opponent reads did not start from the shared record (built default OFF 2026-12-29)

- Symptom: after the six-card Omaha lifetime store (#14405), fitted PLO6 population rates (`plo6-fit:2026-11-14..2026-12-14CT:hands=4020:people=21`), and the six-card shared-record delivery road (#14844) landed on `main`, `OPPONENT_RECORD_SIX_CARD_CONSUMERS` in `server/src/services/OpponentHudStore.ts` remained empty. Consequently, `{opponentRecord}` was attached to 0% of PLO6 decisions and PLO6 Horses could not disprove the Omaha aggressor presumption on Hand #1 from a player's shared record.
- Cause: `server/src/services/theLifetimeStoreKeepsSixCardOmaha.law.test.ts` item 4 kept the six-card delivery road closed until amended by lead-28 countersign (`PLO6-LAW-AMENDMENT.COUNTERSIGN.txt`) alongside a named default-OFF six-card Omaha reader option.
- Fix (default OFF), `plo6OpponentRecordStartsFromHisSharedRecord`: applies the lead-28 countersigned amendment to `server/src/services/theLifetimeStoreKeepsSixCardOmaha.law.test.ts` item 4, registers `plo6OpponentRecordStartsFromHisSharedRecord` in `OPPONENT_RECORD_SIX_CARD_CONSUMERS` so `{opponentRecord}` is delivered to PLO6 cash and tournament decisions from Hand #1 when active (keeping the HUD packet and read instants closed for PLO6 and PLO4/PLO5/NLH packets isolated from PLO6 rows), and wires `HorseOpponentSharedRead` (`sharedLevelFromRecord`, `sharedLevelFromCounts`, `sharedPriorOf`, `SHARED_RECORD_DRIFT.pfr`) with `decisionRecordOf` and `decisionRecordPfOf` into `HorseMind.opponentRead` for PLO6 Omaha presumption disproof from Hand #1.
- What is NOT fixed, said plainly: the option ships default OFF and ungraded; nothing changes in live play until shadow validation and grading pass. The by-size HUD packet and read instants stay closed for PLO6 with no exception.
- HARDENING: `server/src/services/aSixCardOmahaDecisionCarriesTheSharedRecord.law.test.ts` pins the six-card delivery road, amendment, fitted six-card rates, closed HUD packet and read instants, and PLO4/PLO5/NLH isolation; `plo6OpponentRecordStartsFromHisSharedRecord.law.test.ts` proves zero change when off and Hand-1 PLO6 presumption disproof when on; `plo6OpponentRecordStartsFromHisSharedRecordIsFast.law.test.ts` pins on/off relative cost under 1.5x.
