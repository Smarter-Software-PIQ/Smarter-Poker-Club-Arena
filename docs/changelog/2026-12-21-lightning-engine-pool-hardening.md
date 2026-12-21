# Lightning Engine & Fleet Pool Hardening (2026-12-21)

## Summary

Six root-cause engine/fleet source fixes and a mid-day restart recovery law for the daily `.50/1.00` Hold'em and PLO4 Lightning pools and all on-demand Lightning stakes:

1. **Active 1–2 AM Taper Exit Pacing** (`HorseLightningHandoff.ts`, `HorseSessionRotator.ts`):
   - _Root cause_: `holdsFull` zeroed discretionary session-end hazard on full Lightning anchors, so Horses stayed seated until the 02:00 AM window expired and then clumped 9–11 exits in 11 minutes.
   - _Fix_: Added `lightningTaperOverTarget` / `handoff.taperOverTarget(gameId)` and a post-loop rotator pass that gently exits ONE longest-seated askable Horse per ruled pool when `seated > target` and zero humans are seated, gated by `handoff.mayLeave(gameId, false)` (floor + 3-minute spacing), `owesHands`, and `owesBigPotOrbit`.
2. **3-Hour Marathon Lightning Session Cap** (`HorseSessionRotator.ts`):
   - _Root cause_: `holdsFull` prevented full Lightning anchor seats from ever timing out, accumulating 5–6h marathon Horses (`381 min` NLH / `317 min` PLO4).
   - _Fix_: Added `LIGHTNING_MAX_SESSION_MINUTES = 180` bypassing `holdsFull` with `p = 1` (still obeying `handoff.mayLeave`, `owesHands`, and `owesBigPotOrbit`).
3. **Bounded Retry Cooldown for `LightningBankTheWin`** (`LightningBankTheWin.ts`):
   - _Root cause_: Three transient `attempt_failed` leave refusals permanently set `state.finished = true`, stranding Horses with `$999–$1,505` stacks for hours.
   - _Fix_: Replaced permanent shutoff with `RETRY_COOLDOWN_MS = 5 * 60_000` cooldown that resets `attempts = 0` after 5 minutes while preserving immediate burst protection.
4. **Connected-AFK Consecutive Timeout Auto-Sit-Out** (`LightningConsecutiveTimeouts.ts`, `LightningTimeoutSitOutDoor.ts`, `LightningHandHost.ts`, `LightningRegistry.ts`, `index.ts`):
   - _Root cause_: `LightningHandHost` created a per-hand `DisconnectEngine` disposed at hand end, so consecutive timeouts never accumulated past 1 across hands.
   - _Fix_: Added pure cross-hand `LightningConsecutiveTimeouts` tracker (`LIGHTNING_CONSECUTIVE_TIMEOUTS_SITOUT = 3`, reset on any voluntary action, Law 10.5 identical for all players, zero DB writes in `src/lightning`) wired to leader-owned `LightningTimeoutSitOutDoor` invoking anchor `engine.sitOut(userId, true)`.
5. **Mid-Taper Human Re-Boost & On-Demand Dormant Seeding** (`HorseUnionCashPlan.ts`, `HorseFleetManager.ts`):
   - _Root cause_: `HorseFleetManager` passed only `LIGHTNING_HORSE_SEEDED` and raw `lightningPrimeTargets` to `lightningStarterGameSeats`, leaving human-started dormant stakes unprioritized and mid-taper pools below 18 when a human joined.
   - _Fix_: Added `lightningEffectiveSeededAndTargets` unioning `cashPlanLightningHumanGames` into starters and lifting human-occupied pool targets to `>= 18`.
6. **Empty-Pool Horse Think-Time Throttling** (`LightningHorse.ts`, `LightningObserverProjection.ts`, `LightningHandHost.ts`, `LightningRegistry.ts`):
   - _Root cause_: Empty all-Horse pools with zero human players or spectators dealt 20,308 hands/24h at full human-paced cadence.
   - _Fix_: Added `lightningEmptyPoolThinkTimeMs` (1.65x ordinary think time clamped `< actionTimeMs - 3000`) active ONLY when zero human participants and zero human room/public spectators are present; fast-fold and human hands remain byte-identical.
7. **Mid-Day Engine Restart Auto-Recovery Law**: Verified cold-boot reload of `fn_lightning_prime_time_targets`, starter priority, and cycle-1 floor hand-off.

## Hardening & Verification

- Law test: `server/src/services/lightningEngineHardening.law.test.ts`
- Existing law tests preserved: `aRuledLightningPoolIsHandedOffNotDrained.law.test.ts`, `AHorseThatIsAlreadyFoldingFoldsRightAway.law.test.ts`, `ALightningHandsCardsAndMoneyStayWithTheirOwners.law.test.ts`, `LightningBankTheWin.test.ts`, `HorseCashStackCeiling.law.test.ts`.
