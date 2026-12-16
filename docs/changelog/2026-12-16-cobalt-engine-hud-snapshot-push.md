# 2026-12-16 — Engine Shared `tournament_hud_snapshot` Push (#14b) & Client Cross-Layer Hardening

## Summary

- Added `server/src/tournament/tournamentHudRegistry.ts` publishing shared, public tournament HUD snapshots (`tournament_hud_snapshot`) in memory with zero database reads on the broadcast path, zero per-viewer/private/hero fields, zero cash-table overhead, and semantic change-only `updated_at_ms` stamping so `TableStateHub`'s `wireStateEquals` no-op cache and RFC-6902 `DELTA` diffing stay zero-churn.
- Attached `tournament_hud_snapshot` across all four `ServerTableEngine` serializers (`getObserverState`, `getTableState`, `broadcastCurrentState`, `publishIdleState`), automatically purged it via `forgetTournamentLevel` -> `forgetTournamentHudSnapshot`, and wired `TournamentManagerBase` + `TournamentManagerEliminations` to update it purely in memory (2s throttle on high-frequency hands; immediate watched-table push on discrete level, break, wait-progress, add-on, hand-for-hand, and finalization transitions).
- Hardened all 11 cross-layer client issues surfaced during the #14b / #13b readiness audit: unified `freshEngineHud` freshness gating (`<= 30s` + disconnect fallback) and full field wiring in `TournamentHUD.tsx` + `EngineStateClient.ts`, `prizePoolAvailableToPlaces` bubble-protection & Diamond suffix formatting + final-level footer retention + `<1m` break bucket, multi-table break persistence across tab switches in `TableModalsLayer.tsx` + `TournamentBreakScreen.tsx`, bounded cross-mount urgency-cue/CTA dedup + stale `<10s` Add-On wake silence, capture-phase `useDialogEscape` with `locked` Escape swallowing in `RebuyModal`/`AddOnModal`, single ref-counted `BroadcastChannel` singleton in `useUserTableSettings.ts`, `PLAYER_ELIMINATED` PKO/Mystery cleanup & refresh, background-tab alert precision, and reload-safe `seedCustomizationAccountSession`.

## Release Classification

- Touches `server/src/tournament/*` and `server/src/engine/*` (outside `CONTROL_INPUTS`), plus client `src/` and `tests/`.
- Adds zero SQL migrations and zero new engine database doors.
- Backup expectation: certify on isolated Backup automatically after merge to `main`; activate only through the scheduled certified engine cutover window.
