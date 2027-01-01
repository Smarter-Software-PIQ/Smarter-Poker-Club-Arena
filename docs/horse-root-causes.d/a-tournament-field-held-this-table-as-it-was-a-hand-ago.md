---
group: NLH Tournament Short Stacks (nashfin3, 2026-12-28)
options:
  [holdemTournamentAllInCallIsPriced, holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole]
guards:
  [
    server/src/engine/aTournamentFieldHoldsTheTablesOwnStacks.law.test.ts,
    server/src/engine/TournamentBountyPotPersistence.test.ts,
  ]
---

### A tournament decision priced a bust on a field that still held this table as it was a hand ago (nashfin3, 2026-12-28)

Found 2026-12-28 by PLO lane worker nashfin3 for lead-28: one decision in forty had no prize price at all, for the reason `field_reconciliation`.

- Symptom: on 15,637 recorded decisions of Dec 26 and 27 on a complete context (a 1-in-51 sample of tournament hands, every game), the field and this table's chips disagreed in 408 (2.6%), and the prize arbiter gave no answer there. In 407 of them the missing piece was the result of the table's own last hand, 370 times a player who had just gone out; one was an add-on. About three times as many were wrong without anyone counting it: 21% of the decisions near the money and 25% in the money were priced with the opponents at an old stack, 6 to 9% with one off by more than a quarter. By the engine's own bust price, 74 of 1,051 decisions from the last tenth of the field on read a premium wrong by over a tenth.
- Why, in the code: the field comes from `TournamentBrainContext`, one read for the whole event, at most every 20 seconds. The table deals its next hand sooner. `HorseTournamentUtility.buildField` puts the present stacks in place of the old ones and refuses when the total does not agree: right, but blind to who went out. Every other reader (`realIcmInputs` and what it feeds) replaced only the Horse's own stack and never tested the total.
- How it came to be: each reader was given the snapshot and mended what it noticed. The arbiter mended the whole table, `realIcmInputs` one seat, the knockout heads got their own pending store. Nobody owned "the field as this table knows it".
- Why no test saw it: the fixtures build a field that already agrees with the table, and the refusal is one of several honest reasons with a counter, not an error.
- Fix: one place, before any reader. `withTableStacksInField` (called once, in `ServerTableEngineTurns.horseTournamentContext`) puts every dealt player's chips in by player id, carries the players of this table's last hands forward to how those hands ended, and takes out the ones who went out. The total must agree with the read field to the chip, or the read goes on unchanged. Players left, the money flags, the average and the median follow by the loader's own rules. The table writes its last hands at settlement (`settledTableHands`), beside the knockout note.
- Left as before, by design: a player the read does not know yet, one from another table whose old table has played on, chips bought (the add-on), a bust that can still be bought back where one seat moves the money. On the sample 289 of the 408 close exactly.
- Guard: the law plays 38 real contexts through the real table engine, holds the corrected context equal to `deriveContext` of the event without the players who went out at every field size around every line, proves nobody is counted twice, rebuilds the corrected field from the stored record, and fails when anything reads the raw field before the join or a further engine file starts to read the raw snapshot. The settlement test drives the real settlement.
- Live count: `phase6_table_stacks_{already_right,corrected,<reason left as read>}_seen`, one per decision on a complete read; the recorded context carries the same as `tf`. Over 1 in 50 left as read in 5,000 decisions is reported (`table_stacks_still_refused`); the sample stands at 1.1%.
- Gap (open): the public stage stored with a hand, and the snapshot of a hand that is not a Horse's turn, are still the read as it was. They price nothing.
- Gap (open): chips a player bought between hands are not joined; what the wrong prices cost was not measured.
