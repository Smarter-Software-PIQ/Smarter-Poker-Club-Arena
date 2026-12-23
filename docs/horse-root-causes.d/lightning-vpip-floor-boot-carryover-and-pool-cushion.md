---
group: Preflop And The VPIP Floor
options: [lightningVpipFloorLimpOnly]
guards:
  [
    HorseLightningVpipFloorLimpOnly.test.ts,
    server/src/lightning/aLightningHorseHeldToThePoolFloorIsNeverEvicted.law.test.ts,
  ]
---

### lightningVpipFloorLimpOnly boot carry-over and 30-hand pool cushion

- Symptom: testing `lightningVpipFloorLimpOnly` (`lightning_vpip_floor_limp_only_limp`) against the real 30-hand `LightningPoolVpipJudge` (#11766, 25% floor / 30 eligible hands / 10-hand grace) evicted 81/100 tight PLO4 sittings, 45/100 measured PLO4 sittings (23.5% natural VPIP), and 36/100 measured NLH sittings (27% natural VPIP).
- Why: two root causes. First (Class K8, forgotten boot instant), `LightningHorseVpipLedger` kept `firstActivityAt = null` until the first Lightning hand was dealt instead of stamping `startedAt` at construction, so an engine that booted hours before 4:30 PM CST Prime Time marked every opening Prime-Time Horse within 120 s as a restart carry-over (`fromFirstHand = false`), leaving them unsteered for 29 hands while the judge evicted at hand 20. Second (Class K4, unbuffered cliff against raised pots), `lightningVpipFloorLimpOnlyInputs` targeted `ceil(floor * window / 100)` (`8/30` at 25%) with zero raised-pot buffer, so one raised pot as an entered hand rolled off opened the 10-hand eviction countdown.
- How it got there: `LightningHorseVpipLedger` and `lightningVpipFloorLimpOnlyInputs` were built on 2026-11-19 for a 10-hand unjudged window three days before `#11766` (2026-11-22) introduced `LightningPoolVpipJudge` on 30 eligible hands with 10-hand grace.
- Fix: `LightningHorseVpipLedger` stamps `startedAt = this.now()` in `constructor`, and `lightningVpipFloorLimpOnlyInputs` adds `LIGHTNING_POOL_VPIP_LIMP_CUSHION_HANDS = 3` (matching `VPIP_LIMP_BUFFER_HANDS` on 30-hand table windows) on multi-orbit windows (`window >= 20`, scaled proportionally across `fromFirstHand` prefixes), cutting both measured NLH (36/100 -> 0/100) and measured PLO4 (45/100 -> 0/100) evictions to 0/100 while keeping `lightningVpipFloorLimpOnly = off` byte-identical (0 differences).
- Guard: `server/src/lightning/aLightningHorseHeldToThePoolFloorIsNeverEvicted.law.test.ts` and `HorseLightningVpipFloorLimpOnly.test.ts`. Reverting either `startedAt` or `LIGHTNING_POOL_VPIP_LIMP_CUSHION_HANDS` fails the Prime-Time boot and 100-sitting judge suites.
- Gaps: none found.
