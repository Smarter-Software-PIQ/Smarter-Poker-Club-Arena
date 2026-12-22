---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/everyReferenceExitNamesItsBranch.law.test.ts,
    server/src/services/aRecordFieldReadBackReadsEveryDeclaredField.law.test.ts,
  ]
---

### Most decision records said only "reference" (found by the week audit of December 21; fixed 2026-12-22 by PLO lead-24 worker branchrec24)

- Symptom: 954 No Limit hands were read and the cause of many Horse mistakes (postflop calls and folds against a bet, one-pair river bets, checks of strong hands, folds to tiny bets) could not be traced from the stored record. Three days to December 22, one hand in five: 20% of 466,000 decisions said `reference`, 72% said `t6:intent_engine:...` (the preflop range play, no rule named).
- Why: the record (2026-12-13) was built from what the brain already receipted: a rule receipt is written when a rule CHANGES the reference action. The reference evaluators themselves have 373 exits and none of them left a trace, so exactly the ordinary decisions were unexplained.
- Fix: each exit returns through `decidedAt(code, decision)` with a code from one declared list; the record stores the last one (`b`), the action it chose when another was played (`ba`) and the equity and price it compared (`in`).
- Hardening: the law walks the source of the evaluators and fails on an exit with no code, an undeclared code or a code used twice; the live read-back fails above 2% unnamed.
