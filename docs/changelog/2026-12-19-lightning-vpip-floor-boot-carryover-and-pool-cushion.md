# Lightning Horse VPIP floor boot carry-over and 30-hand raised-pot cushion (2026-12-19)

## Why it broke

1. `LightningHorseVpipLedger` initialized `firstActivityAt` lazily on the first dealt Lightning hand instead of at engine process construction (`startedAt`). After an afternoon with zero Lightning hands, the first hand of 4:30 PM CST Prime Time set `firstActivityAt = 16:30 CST`, misclassifying every opening Prime-Time Horse seated in the first 120 seconds as a restart carry-over (`fromFirstHand = false`) and suppressing VPIP-floor steering for 29 hands while `LightningPoolVpipJudge` warned at hand 10 and evicted at hand 20.
2. `HorseLogic.lightningVpipFloorLimpOnlyInputs` (written 2026-11-19 before `#11766` added the 30-hand `LightningPoolVpipJudge`) carried zero raised-pot buffer (`8/30` at `25%`), so a single raised pot when an entered hand rolled off dropped the Horse to `7/30` and started the 10-hand eviction grace.

## Fix and hardening

- `LightningHorseVpipLedger` captures `startedAt = this.now()` in `constructor`.
- `HorseLogic.lightningVpipFloorLimpOnlyInputs` adds `LIGHTNING_POOL_VPIP_LIMP_CUSHION_HANDS = 3` (matching `VPIP_LIMP_BUFFER_HANDS`) on multi-orbit pool windows (`window >= 20`, scaled across `fromFirstHand` prefixes), keeping `lightningVpipFloorLimpOnly = off` byte-identical (`0` differences) and `HorsePhase6Attribution` (`referenceReturnShape`) automatically aligned.
- Registered law `server/src/lightning/aLightningHorseHeldToThePoolFloorIsNeverEvicted.law.test.ts` and root-cause entry `docs/horse-root-causes.d/lightning-vpip-floor-boot-carryover-and-pool-cushion.md`.
