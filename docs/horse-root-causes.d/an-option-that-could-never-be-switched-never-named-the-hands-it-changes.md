---
group: Records
options: [nashPushFoldIcm]
guards: [aPayJumpPushFoldChangeIsRecordedPerHand.law.test.ts, aNashPushFoldIcmIsFast.law.test.ts]
---

### An option that could never be switched never named the hands it changes (2026-12-27)

- Symptom: `nashPushFoldIcm` (near-the-money shoves and calls priced on the prize money, built 2026-11-15) was replayed for the first time on 2026-12-27 and was to be watched live. The moment its off-only lock was lifted, three build gates refused it: it recorded no per-hand receipt, named no acted receipt and had no decision-cost law. It only counted the decisions in which it read the pay jump (`pay_jump_push_fold_seen`), so nobody could have said afterwards which hands it changed.
- Why and how: each of those gates asks only options that can be switched (`aLaneOptionNamesItsChangesPerHand`, `everyShadowOptionKnowsItsActedReceipts`, `aPricedOptionProvesItsDecisionCost` all skip an off-only option). The option was registered off-only on the day it was built, under a hold agents had written into the registry, so none of the three ever asked it, and the work each demands was never done. The lock hid the debt instead of recording it.
- Fix: where the option made its pay-jump read (telemetry armed, preflop), `HorseLogic.decide` makes the same decision once more with the option off on the same draw and records `pay_jump_push_fold_changed` when the action differs, as `omahaBetReadIsLifetime` does. It decides nothing. The receipt is registered for the per-hand record and derived into the acted-receipts table, and the option has its cost law. The option is unlocked for watch-only; it stays default OFF, and `on` still needs evidence it does not have (9 of 10 bars).
- Guard: `aPayJumpPushFoldChangeIsRecordedPerHand.law.test.ts` (one receipt per changed decision, none otherwise; answer, draw position and next decision equal with recording on and off; red on the code before the receipt) and `aNashPushFoldIcmIsFast.law.test.ts`. The three gates above now hold it like any switchable option.
- Gap (open): other options locked off-only may owe the same three things; each shows it only when its lock is lifted. An off-only entry does not say what its option would owe.
