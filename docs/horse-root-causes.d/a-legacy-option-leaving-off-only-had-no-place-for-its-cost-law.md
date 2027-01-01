---
group: Process Defects Found On The Way
options: [nashPushFoldIcm]
kind: process
guards:
  [
    server/src/engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts,
    server/src/engine/aPricedOptionProvesItsDecisionCost.law.test.ts,
  ]
---

### A legacy option leaving off-only had no place to register its cost law

- Symptom: on 2026-12-27 the pull request that makes `nashPushFoldIcm` switchable for watch-only could not be made green. Once the option stops being off-only, `aPricedOptionProvesItsDecisionCost` asks for its relative-cost law or a reasoned exemption. Its cost law existed on that branch (a relative-cost law of the pay-jump read), but the only place to name it was the legacy `OPTION_COST_LAWS` literal, frozen since 2026-12-10 (`aNewOptionDeclaresItselfInItsOwnFile`: "every legacy name of every registry is frozen"), and an amendment file was refused a cost law ("field costLaw is not allowed in an amendment"). The earlier proof run of that pull request had not run the freeze law, so the entry sat in the frozen list unseen until the laws were run one by one.
- Why: the registry split of 2026-12-10 gave new options their own file and existing options an amendment for new receipts, and barred amendments from everything that is "the option's own". That was right for the switch, scope, class, basis, stage and acted receipts, which an existing option already has. A cost law is different for one class of option: one registered off-only before the cost gate asked anything of it has none, and must bring one the day its hold is lifted. No declared form covered a legacy option's first cost law, and the only two ways the laws let through were an edit of the frozen list or an exemption that would say the option has no cost worth a law, which is untrue.
- Guard: an amendment may carry `costLaw` only to ADD a cost law to a legacy option that has none. The engine refuses to load an amendment cost law for an option that already has a cost law in the legacy list (`withDeclaredEntries`) or an exemption (`amendmentCostLawRefusals` in `HorseOptionCostProof.ts`), and the loader refuses two amendments that each carry one for the same option. `server/src/engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts` holds both arms (admitted when none exists; refused when a law or an exemption exists; the same amendment passes against tables that lack the name, so the refusal is what bites) and that an amendment still never carries a switch, scope, class, basis, stage or acted receipts. The effect is stricter, not looser: a legacy option that leaves off-only now has exactly one honest way through the cost gate, its own measured law.
- Gaps: the real home of a legacy option is its own declaration file (the planned move of the legacy lists, PLAN-PR2); until then its facts are split between the frozen literals and its amendments. A proof run that names its laws by hand can still miss a registry law; the hosted checks run them all, a local run only the ones it names.
