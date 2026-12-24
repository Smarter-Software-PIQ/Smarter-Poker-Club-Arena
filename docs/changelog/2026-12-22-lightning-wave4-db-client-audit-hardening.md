# 2026-12-22 — Lightning Wave 4 DB, Ops & Client UX Audit Hardening

## Database & Ops Permanent Fixes (`20261222204500_lightning_wave4_audit_hardening.sql`)

1. **Active-only human demand, pool sizing & census (`fn_cash_cluster_human_demand`, `fn_ca_horse_lightning_pool_room`, `fn_cash_prime_time_census`)**: Sitting-out or disconnected humans inside `lightning_pool_session` previously held demand true past 1:00 AM, inflated the pool target by an extra ring, and suppressed post-taper stranded-Horses alerts. Fixed by requiring `ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')` and a non-sitting-out anchor seat.
2. **Durable morning digest persistence (`fn_cash_lightning_morning_digest`)**: The 08:05 CST `pg_cron` job previously discarded its return value. Fixed by persisting each day's bounded summary into `public.lightning_alert_sweep_state` under a deterministic UUID key (`morning_digest:<uuid>`) satisfying `key_shape` and `detail_bounded`.
3. **Indexed dormant demand & lobby reads**: Added `CREATE INDEX CONCURRENTLY IF NOT EXISTS` preamble indexes on `lightning_pool_session(player_id)` and `cash_player_session(cluster_id, opened_at DESC)` and updated `fn_cash_lightning_dormant_demand` (early `dormant` join + indexed `cash_player_session_id` FK) and `fn_lightning_prime_time_lobby_read` (indexed `EXISTS`).
4. **Cluster mode enforcement (`fn_lightning_prime_time_check`, `fn_lightning_prime_time_evening_report`)**: In-window floor compliance now requires `cluster_mode = 'lightning'`.
5. **Runbook mapping (`fn_lightning_alert_raise`)**: Mapped `'lightning_bomb_pot'` to `docs/runbooks/lightning-prime-time.md#bomb_pot`.
6. **Overnight session-day & NULL-safe leg filter (`fn_lightning_prime_time_evening_report`)**: Anchored `p_date IS NULL` to the active overnight session-day and guarded `coalesce(a.leg, '') NOT IN (...)`.
7. **Anchor-specific orphan reaper (`fn_ca_lightning_reap_orphaned_sessions`)**: Checks the session's own `anchor_seat_id` so dead-anchor orphans never block re-entry, and emits `skipped_active`.
8. **Closed-game guards**: Excluded disabled/closed games (`enabled`, `lightning_enabled`, `closed_at IS NULL`) from `v_next` in `fn_lightning_prime_time_lobby_read` and `dormant` in `fn_cash_lightning_dormant_demand`.
9. **Dynamic taper collapse window & bounded retention delete**: `fn_cash_lightning_taper_health` scales the collapse window to 75% of `taper_minutes`; `fn_lightning_prime_time_check` bounds retention deletes to `LIMIT 2000`.
10. **Fri/Sat CI Evening Rehearsal (`scripts/ci/sql/lightning-prime-time-evening.sql`)**: Steps 5d, 5c, and 6 now honor `weekend_ends_local` on Fridays and Saturdays.

## Client UX, Multi-Table & Accessibility Fixes

1. Moved `<LightningJoining>` and feeder-conversion `<LightningEndedNotice>` from the footer ternary into `.table-container` in `TablePage.tsx`.
2. Routed seated Lightning card `"Return To Game"` in `ArenaLobbyGameCard.tsx` through `ctx.onJoinTable` (`lightningJoinRoute`) instead of spectator `onViewTable`.
3. Added 1-second `pruneLightningDecisions` urgency tick and `LightningSession.css` import in `MultiTablePage.tsx`.
4. Guarded `LightningEntryPage.tsx` `?join=1` auto-join on `mine.rows !== null` and `!entryFreeze.freeze.frozen`.
5. Surfaced `cashoutRestriction`, `cashoutRestrictionExpiresAt`, and `onRetryBalance` in `LightningEntryPage.tsx` `<BuyInModal>`.
6. Enabled `Shift+N`/`Shift+D`/`Shift+P` shortcuts in `MultiTablePage.tsx` whenever any mounted tab is a Lightning room.
7. Registered `markLightningRoom` and added `engineSocketMux.reannounceLightningPlatform(tableId)` for late-discovered new-tab/bookmark Lightning rooms.
8. Stopped `LightningEndedNotice` from nesting `ChipStackReport` inside `SpadeConsole` (`inline`), and emitted `TABLE_LEFT` + `CLOSE_TABLE_TAB` in embedded multi-table mode.
9. Added `useFocusTrap` and capture-phase `Escape` (`stopPropagation`) to `LightningHandReplayModal.tsx`.
10. Guarded `confirmLightningBuyIn` with `routeGeneration` and added `{ replace: true }` + `writeLightningPrefs` on `rejoinLightningSeat`.
11. Switched `resolveLightningSeatRooms` to `Promise.allSettled` so one failing cluster never aborts recovery of sibling clusters.
