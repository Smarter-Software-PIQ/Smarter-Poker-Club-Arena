# 2026-12-29: PLO6 opponent record starts from his shared record (default OFF)

- Applied the lead-28 countersigned amendment (`PLO6-LAW-AMENDMENT.COUNTERSIGN.txt` / `plo6-law-amendment.diff`) to `server/src/services/theLifetimeStoreKeepsSixCardOmaha.law.test.ts` item 4.
- Added `plo6OpponentRecordStartsFromHisSharedRecord` (default OFF, not graded) as the first named reader in `OPPONENT_RECORD_SIX_CARD_CONSUMERS` (`server/src/services/OpponentHudStore.ts`), enabling `{opponentRecord}` delivery on PLO6 cash and tournament decisions from Hand #1 when active while keeping the HUD packet and read instants closed for PLO6 and PLO4/PLO5/NLH packets free of PLO6 rows.
- Wired `HorseOpponentSharedRead.ts` and `OpponentRecordDecision.ts` (`decisionRecordOf`, `decisionRecordPfOf`) into `HorseMind.opponentRead` for PLO6 Omaha presumption disproof (`presumedAggressorRead` / `neutralUnknownRead`) from Hand #1.
- Off (default): 0 decisions change and `{opponentRecord}` is not attached to PLO6 decisions.
- Added law test `server/src/engine/plo6OpponentRecordStartsFromHisSharedRecord.law.test.ts` and relative-cost law `server/src/engine/plo6OpponentRecordStartsFromHisSharedRecordIsFast.law.test.ts`.
