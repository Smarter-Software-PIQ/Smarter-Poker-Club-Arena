# 2026-12-22 — Lightning Wave 3 DB, Cron & Client UX Audit Hardening

## Database & Cron Root Causes Fixed (`20261222061318_lightning_wave3_audit_fixes_taper_orphan_lobby_evening_and_crons.sql`)

1. **DST Fall-Back Saturday + `weekend_ends_local` skipping taper (`fn_lightning_prime_time_state`, `fn_lightning_prime_time_running_games`)**:
   - Unified `in_window`, `in_ramp`, and `tapering` on a single DST-safe UTC boundary (`start_ts`, `end_ts`, `next_start_ts`, `next_end_ts`) and exposed `window_starts_at` / `window_ends_at` so `running_games` honors `weekend_ends_local` and DST without duplicating clock math.
2. **Mid-session `hands_today` reset, 61-bucket pace, and non-host-club union members (`fn_lightning_prime_time_lobby_read`)**:
   - Anchored `hands_today` to `window_starts_at` in `r.tz`, fixed `hands_per_hour` to strict `>` 60 minutes, and admitted active members of any club in the same union as `p_club_id` while preserving strict cross-union isolation (T9).
3. **Silent morning alert opt-in (`fn_set_lightning_prime_time_evening_alerts`)**:
   - Defaulted `enabled` on new rows to whether the user has prior Lightning history instead of unconditionally `true`.
4. **Taper health blind spot & premature auto-close (`fn_cash_lightning_taper_health`, `fn_lightning_prime_time_check`)**:
   - Extended collapse check to `60..2700s` (first 45 min of taper), made post-taper stranded-Horses check unbounded from `900s` until next active window, and closed stale `prime_time_ramp` / `prime_time_floor` alerts when `active` flips false.
5. **Orphan session reaper gaps & missing cron (`fn_ca_lightning_reap_orphaned_sessions`)**:
   - Excluded closed tables from active-seat check, emitted `pool_player_left` into `cash_cluster_events`, included `reaped` alias alongside `closed`, and scheduled off-minute 15m cron `lightning-orphan-session-reap-15m` (`4,19,34,49 * * * *`).
6. **Dormant demand blind to `must_move` & inaccurate `live_seated` (`fn_cash_lightning_dormant_demand`)**:
   - Combined `lightning_pool_session` and `cash_player_session`, excluded Horses/closed/tournament/sat-out seats from `live_seated`, and used `LEFT JOIN profiles`.
7. **Evening report missing weekend/DST/taper alerts, `no_game_running` spam, and unwired morning digest (`fn_lightning_prime_time_evening_report`, `fn_lightning_prime_time_alert_send`, `lightning-morning-digest-daily`)**:
   - Honored `weekend_ends_local` & DST `v_to`, extended alert scan to `v_taper_to + 1h`, deduped `no_game_running` audit rows per `(alert_date, alert_slot)`, and scheduled off-minute daily cron `lightning-morning-digest-daily` (`18 14 * * *`).

## Client UX, Accessibility & Wiring Root Causes Fixed

- `LightningInPoolHud`: persisted `onboardingSeen` on 4.5s auto-dismiss; prevented false 5 PM prompt on error/fallback responses; fixed `Hand #null` and `+0.00 Chips`; added unmount/in-flight race cancellation & `poolSessionId` reset; cleared 375px portrait collisions with `.chat-collapsed` and `.lightning-leave-control`; used cobalt/ice ink palette & 44px mobile touch targets.
- `TablePage`: gated HUD on `!lightningRoomClosed`; wired real `canAddAnotherTable` from `useLightningMySessions` + device limit; opened sibling pool safely in a new tab without dropping active room or `/multi-table`; routed keyboard `F` through `foldIntent`; kept `LightningNextHand` eligible on `'paused'`.
- `ActionPanel`: handled `foldIntent` and `actionTurnKey` reset + reset guard on Check/Call/Raise/All-In + 44px buttons & `:focus-visible`.
- `HomePage` & `LightningPrimeTimeBanner`: probed all user club UUIDs via `fetchLightningPrimeTimeForClubs`; added `.lightning-prime-banner--compact` CSS; included speed in button `aria-label`; removed hardcoded `.50/1.00` off-hours copy.
- `LightningEntryPage` & `useLightningSessionData`: cleared stale `poolHealth` on `clusterId` change; included `closedLabel` and `joinable === false` in `entryIsDormantOrClosed`; added `:focus-visible` on redirect buttons.
- `lightningJoinBuyIn`: matched real Postgres concurrent buy-in uniqueness errors (`Player already seated at this table`, `idx_unique_active_user_per_table`, `idx_table_seats_one_active_per_user_per_table`).
- `MaintenanceBreakBanner`: prevented 15s `thawedNotice` timer from burning invisibly during `phase === 'resuming'`; raised dismiss button to 44x44px with `:focus-visible`.
