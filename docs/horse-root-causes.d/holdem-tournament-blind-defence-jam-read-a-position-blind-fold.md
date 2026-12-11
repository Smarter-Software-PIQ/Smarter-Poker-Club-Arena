---
group: Hold'em
options: [holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds]
guards: [aHoldemTournamentBlindDefenceJamIsPricedOnMeasuredFolds.law.test.ts]
---

### holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds (PLO lead-19 bd3, 2026-12-11): the blind's jam was priced on a fold share that reads the price but not the opener's position

- Symptom: `holdemTournamentBlindDefenceIsRobustlyPriced` is watch-only. The audited sets fault folds it turns into calls where the audit priced the all in higher (two HVH48-E decisions were left uncleared by the independent re-judging of 2026-12-11).
- Why and how: the robust rule prices the all in under three models; the measured one (`priceRaiseDefence` on `HorseHoldemTournamentRaiseDefencePriors.data.ts`, `openFoldToJam`) reads the opener's fold by the price alone, pooled per event. Measured with each player counted once (16,516 events, 1,010 openers, 2026-11-20 to 12-09): the fold depends as much on his position as on the price (price 0.36-0.38: four or more behind 18%, the button 62%), so the pooled share is too high against early openers and too low against late ones, and a jam that beats the call against a late opener was priced below it.
- What the measurement also showed: at the two named decisions (small blinds of 9.7 and 7.9 big blinds against an opener first to act, prices 0.333 and 0.30) the opener folds about 1% of the time; the all in there is worth less than the call. The audit's all-in price at those nodes comes from a response cell that does not read the price (a deep opener folds 59% to jams of every size but 7.5% to jams of 10 big blinds or less).
- Fix: behind a new default-OFF option, the predecessor's rule unchanged; where it turns a fold into a call, the all in is priced once more on the measured fold by position and price (`HorseHoldemTournamentOpenerFoldToJam.data.ts`) and replaces the call only where it is 0.10 big blinds above the call on that price and 0.10 above folding under every model (`HorseHoldemTournamentBlindDefenceMeasuredJam.ts`).
- Guard: `aHoldemTournamentBlindDefenceJamIsPricedOnMeasuredFolds.law.test.ts` (the table, the rule, off is off, the only difference from the predecessor, no random draw, cost).
- Result (one pre-registered grade, 2026-12-11): real hands +0.871 +/- 0.035 big blinds per changed decision against live play (n 4,197), the added step +0.863 +/- 0.150 against the predecessor's call at full realisation (n 384). Evidence NOT MET: HVH48-E 3 fixed / 11 newly wrong (unchanged), HVH-TRN2 200 / 52 against the predecessor's 211 / 52, the two named decisions stay calls, cost 1.57 on the nodes of the added step (limit 1.5), and the scope bar's raise count (15, a majority-of-three-seeds labelling effect).
- Gap (open): the predecessor's measured model still reads the position-blind fold for the all ins the robust rule itself chooses; this option changes only the fold-to-call nodes. One table serves every opener (18 of its events are people).
