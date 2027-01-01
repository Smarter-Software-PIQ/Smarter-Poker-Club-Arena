---
group: PLO Turn And River Raises (bettor3, 2026-12-28)
options: [omahaTurnRiverRaiseNeedsNuts, omahaTurnRiverRaiseIsPriced]
guards:
  [
    server/src/engine/theNutRulesCallAnswersARaise.law.test.ts,
    server/src/engine/horseDecision/client.test.ts,
    server/src/engine/noGameOrCountIsLeftOutByEveryCaller.law.test.ts,
  ]
---

### The nut rule's call was admitted after a fold, and where no call was on offer (bettor3, 2026-12-28)

- Symptom: none in play. Found by review of the six-card twin of the rule (#14850), whose check had been copied from this one. The receipt check in `responseValidation.ts` admitted a PLO4/PLO5 call from the nut rule or the priced raise rule after a wager node entered as a fold, and it never read the legal actions.
- Why: the two rules only answer a raise. A step inside the node may raise a fold first and the rule then makes the call, so the check let `fold` in. It saw only how the node was entered and left, and could not tell that chain from a fold that became the call by nothing. The menu was forgotten because rule and check read the same spot and the spot did not ask it.
- Fix: the spot (`omahaRaiseNeedsNutsScope`) is empty where the menu holds no call and the stack is not taken whole, for the rule and for its check. The live check is handed the route of the decision's own record (`decisionRecord.rt`, the same reply), and `omahaFoldEntryMayHoldARaise` refuses the call when that route shows a fold that became the call and no raise. No record, a full one or one that does not name the change refuses nothing: a refused reply can cost the seat its hand.
- Guard: the law forges both cases for both games and both rules, and holds each kind of silent record as admitted. `client.test.ts` sends the reply through the live client, fast and second look, and fails if the record is not handed over.
- Second guard, same day, other fault: `omahaTierRequirement` had six-card answers behind a default count that its one caller never passed. `noGameOrCountIsLeftOutByEveryCaller.law.test.ts` lists every such argument with its reason.
- Gap (open): another rule's admission can still let a fold that became the call through (the priced call or fold does so by design), so this closes one door, not the chain.
- Gap (open): a reply whose record says nothing is admitted as before.
