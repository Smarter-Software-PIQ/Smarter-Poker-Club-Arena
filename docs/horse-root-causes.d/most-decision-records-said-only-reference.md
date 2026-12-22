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
- The same gap one layer later (found by plo6loss25 on December 22): rules inside the `wager_rules` node that replaced the action left a bare `node:wager_rules` (PLO6 V58/V59 river folds, about 530 a week; the PLO4 paired river folds of hand 92ebe277), and a preflop fold turned into a call by the VPIP floor call-down left only the fold's trail (it reads as "ends at owner:phase11:candidate"; that owner did not act). The stage receipts of 2026-11-19 were put on the middle of that chain only.
- Fix: each exit returns through `decidedAt(code, decision)` with a code from one declared list; the record stores the last one (`b`), the action it chose when another was played (`ba`) and the equity and price it compared (`in`).
- Fix, second layer: such a rule runs through `namedStep(name, before, run)`; on 17,127 replayed states 135 of 135 bare nodes now name their rule.
- Hardening: the law walks the source of the evaluators and fails on an exit with no code, an undeclared code or a code used twice, and on a rule of the `wager_rules` node, a later assignment in the reference node or a Phase 10-13 candidate that can replace the action without a name; the live read-back fails above 2% unnamed.
