# 2026-12-22 — Lightning Wave 3 Engine & Transport Audit Hardening

## Root Causes & Permanent Source Fixes

1. **Direct Lightning consecutive-timeout sit-out failure (`LightningTimeoutSitOutDoor.ts`, `LightningConsecutiveTimeouts.ts`)**
   - _Why it broke_: `requestLightningTimeoutSitOut` invoked `engine.sitOut(playerId, true)` without passing `{ completedLightningOccupancyId: anchor.occupancyId }`, causing direct Lightning entrants (0 classic hands played at the anchor) to fail with `SITOUT_HAND_REQUIRED`. Additionally, `LightningConsecutiveTimeouts.recordVoluntaryAction()` did not bump `askToken`, allowing a late async sit-out completion callback to mark an active player `satOut`.
   - _Fix_: Pass `{ completedLightningOccupancyId: anchor.occupancyId }` to `engine.sitOut`; bump `askToken` and clear `askedAtMs` on voluntary action.

2. **Orphan pool session reaper response mismatch, missing freeze guard, boot race, and thaw coverage (`LightningOrphanSessionDoor.ts`, `GameServer.ts`)**
   - _Why it broke_: `reapOrphanedLightningSessions` read `rec.reaped`, while SQL `fn_ca_lightning_reap_orphaned_sessions` returns `closed`; it lacked an in-door `isMaintenanceFrozen()` guard, ran concurrently with `reconcileLightningPresence`, ran only on boot (never on maintenance thaw), and `GameServer.ts` called `this.lightningOperatorEvents.start()` twice.
   - _Fix_: Read `rec.closed ?? rec.reaped ?? 0`, defer cleanly when `isMaintenanceFrozen()`, remove duplicate `lightningOperatorEvents.start()`, sequence `await reapOrphanedLightningSessions('engine_restart')` ahead of `reconcileLightningPresence`, and subscribe `onMaintenanceThaw` (cleaned up on `stop()`).

3. **Lazy snapshot retention, post-dispose observer corruption, replay-window wipe, and `ObservedHands.finished` leak (`TableStateHub.ts`, `LightningHandHost.ts`, `LightningObserverProjection.ts`)**
   - _Why it broke_: Finished `LightningHandHost` instances left deferred lazy providers in `TableStateHub.rooms` and `LightningObserverProjection`, pinning object graphs and risking post-dispose evaluation; `publishLazy` cleared active `<15s` mobile delta-replay buffers; and `LightningObserverProjection.event()` dropped `hand_history_saved` when the last observer detached mid-hand, leaking `ObservedHands.finished`.
   - _Fix_: Add `TableStateHub.clearLazyProviderIfOwner` and `hasActiveReplayWindow`; capture pre-dispose `terminalPublicSnapshot()` and guard lazy closures with `this.disposed`; keep `<15s` replay-window rooms on eager `publish()`; always forward `hand_history_saved` for receipt drain; freeze a static terminal snapshot under a lightweight owner in `LightningObserverProjection.finished()`.

4. **Per-player presence debounce & fast reconnect path (`LightningPresenceReporter.ts`)**
   - _Why it broke_: One shared cluster timer caused later-disconnecting players to flush prematurely on an earlier player's 10s timer and pushed reconnects and retry backoffs to 10s–80s (exceeding the 30s disconnect timeout).
   - _Fix_: Track per-player `dueAtMs` deadlines with 10s disconnect grace and 2s reconnect/retry-base debounce.

5. **Synchronous maintenance freeze/thaw status propagation (`freezeState.ts`, `LightningSupervisor.ts`)**
   - _Why it broke_: `LightningSupervisor` only discovered freeze/thaw on its 15s reconcile poll, leaving up to 15s of stale status (including live hands dealt under a stale `'paused'` banner after thaw).
   - _Fix_: Add `onMaintenanceFreeze` alongside `onMaintenanceThaw` and subscribe `LightningSupervisor` to broadcast immediately on both edges.

6. **Live player-agnostic anti-collusion wiring & IPv6 edge fixes (`LightningCollusionConstraint.ts`, `EngineWebSocketServer.ts`, `server/src/index.ts`, `LightningRegistry.ts`)**
   - _Why it broke_: `LightningCollusionConstraint.ts` was unwired from production traffic and missed bracketed `[ipv6]:port` and full `fe80::/10` (`fe80-febf`) link-local ranges.
   - _Fix_: Normalize bracketed `[ipv6]:port` and full `fe80::/10`, forward optional socket `meta` (`clientIp`, `deviceFingerprint`) through `onConnect` into `LightningRegistry.connect` (cleared on last disconnect), and run `checkFormedHandCollusion` inside `LightningHosting.startHand` as a non-blocking player-agnostic audit hook.
