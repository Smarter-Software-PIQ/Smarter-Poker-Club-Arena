# 2026-12-22 — Lightning Prime Time Wave 2 Hardening (Track B: Engine, Presence & Efficiency)

## Summary

Hard-coded, permanent Wave 2 engine fixes and regression-hardening (staged and certified on Backup Engine; activates in the 04:00–04:05 America/Chicago maintenance window):

1. **Zero-Subscriber Quiet-Hour CPU Savings (`LightningHandHost`, `LightningObserverProjection`, `LightningRegistry`)**:
   - Wired `TableStateHub.publishLazy` and `onPublicStateLazy` so 0-human quiet-hour hands skip eager `projectLiveHandState`, `cloneJsonWire`, JSON-patch diffing, and zero-subscriber `emitEvent` broadcasts, while delivering an immediate fresh `SNAPSHOT` on demand whenever a late viewer or player socket subscribes.
2. **Mobile Network Handoff Grace (`LightningPresenceReporter`)**:
   - Raised `LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS` from `2,000 ms` to `10,000 ms` to absorb 3–9s mobile Wi-Fi ↔ 5G handoffs cleanly without premature disconnect stamps or RPC churn.
3. **Maintenance Pause Broadcast (`LightningSupervisor`)**:
   - Broadcasts `lightning_cluster_status: 'paused'` to all active Lightning cluster rooms when `this.frozen()` engages during maintenance breaks and clears back to `null` automatically on thaw.
4. **Post-Restart Orphaned Pool Session Reconciliation (`LightningOrphanSessionDoor`, `GameServer`)**:
   - Invokes `fn_ca_lightning_reap_orphaned_sessions('engine_restart')` alongside post-boot presence reconciliation (guarded by `!isMaintenanceFrozen()` and fail-closed on missing function during deploy windows).
5. **Player-Agnostic Anti-Collusion Pair Constraint (`LightningCollusionConstraint`)**:
   - Pure hard eligibility constraint rejecting shared verified public IPs and shared device fingerprints while explicitly excluding loopback/RFC1918/Docker/CGNAT proxy IPs (zero horse flags, zero risk scores, zero DB writes).
6. **Regression Hardening**:
   - Added `server/src/services/lightningWave2EngineHardening.law.test.ts` + `docs/laws.d/server-src-services-lightningWave2EngineHardening.md`.
