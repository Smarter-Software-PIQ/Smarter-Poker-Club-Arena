# 2026-12-22 — Lightning Prime Time Wave 2 Hardening (Track A: DB, Telemetry & Client UX)

## Summary

Hard-coded, permanent Wave 2 fixes and regression-hardening across Supabase SQL migrations and Club Arena client UX for `.50/1.00` NLH & PLO4 Lightning pools:

1. **Database & Operations (`20261222003641`, `20261222003742`)**:
   - Raised `.50/1.00` `peak_target_players` to `24` (full 4-table 6-max liquidity during 17:00–23:00 CT) and `alert_latency_wait_min_pool` to `25` (eliminating false peak-hour wait-leg warnings while keeping server-leg alerts strict).
   - Added `weekend_ends_local` column + two-phase CHECK + `fn_lightning_prime_time_state` weekend extension support (defaulting to `NULL` on daily `10:00–01:00` rows to preserve owner schedule & DST Fall-Back safety).
   - Added `fn_cash_lightning_taper_health` wired into `fn_lightning_prime_time_check` to guard the `01:00–02:30` taper against instant collapse or stranded Horses (`prime_time_taper` alert + runbook section).
   - Added `fn_ca_lightning_reap_orphaned_sessions` (reaps ghost open `lightning_pool_session` rows with no live seat/hand/reservation), `fn_cash_lightning_dormant_demand` (tracks demand on dormant pools), and `fn_cash_lightning_morning_digest` (automated morning health readout).
   - Backfilled historical `cash_lightning_game_minute.person_rake` where `person_hands > 0 AND person_rake = 0` and simplified `fn_cash_lightning_experience_rollup`.
   - Fixed `fn_lightning_prime_time_alert_send` deduplication so `sent = 0` alert slots log once per slot instead of repeating across retries while preserving late opt-in delivery.
   - Enriched `fn_lightning_prime_time_lobby_read` with `hands_today`, `hands_per_hour`, `median_wait_ms`, and `total_hands_today`.
2. **Client UX & Safeguards**:
   - Mounted `<LightningInPoolHud>` in `TablePage` upper-right HUD (live pool count, hands/hr, 1-tap Auto-Top-Up toggle, non-blocking Last Hand mini-drawer with close `X`, 1-tap sibling pool quick-add, one-time onboarding tip, and post-5-hand 5 PM peak alert prompt via `usePlayerPreference`).
   - Added inline 1-tap `"Check Is Free. Fold Anyway?"` guard (`confirmFreeCheckFold`) on Lightning `ActionPanel` and explicit `"Fast Fold"` label (`lightningFastFold`) on priced out-of-turn `PreActionBar`.
   - Surfaced live `Hands Today` and `Hands/Hr` telemetry in `LightningPrimeTimeBanner` and mounted a compact live-only strip on `HomePage`.
   - Added 1-tap redirect bar to live `.50/1.00` sibling pools on dormant/closed `LightningEntryPage` (preserving `<LightningCashEntryCard>` law).
   - Added 15s dismissible post-maintenance thaw notice in `MaintenanceBreakBanner`, friendly Spec Rule 725 copy in `lightningJoinBuyIn`, and cross-tab / `anchor_seat_left` recovery hints in `lightningReconnect` + `LightningEndedNotice`.
3. **Regression Hardening**:
   - Added `tests/lightning-wave2-hardening.law.test.tsx` + `docs/laws.d/tests-lightning-wave2-hardening.md`.
