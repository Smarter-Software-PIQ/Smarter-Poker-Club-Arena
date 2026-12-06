# Smarter HUD Operations: Club & Tournament Switches, Rollback Plan, Spectator Gate & Integrity Sink (2026-12-05)

## Summary

Delivers Lane B (HUD Operations) on `feat/hud-ops-switches-rollback-integrity`:

1. **Whole-Club and Per-Tournament "HUD Off" Switches (`20261206004054_player_hud_club_and_tournament_switches.sql`):**
   - Extends `public.fn_player_hud_set_table_switch(uuid, boolean)` and `public.fn_player_hud_get_table_switch(uuid)` (preserving exact signatures, `{ ok, key, hud_off }` return shape, and `fn_can_create_games` authorization) so `p_key` accepts `clubs.id`, `tournaments.id`, `cash_games.id`, or `tables.id` (`coalesce(t.cluster_id, t.tournament_id, p_key)`).
   - Extends `public.fn_player_hud_table_switch_read(uuid)` (`service_role`) to evaluate `public.player_hud_table_switches` across `ARRAY[p_key, v_cluster, v_tourn, v_club]` with `bool_or(s.hud_off)` so a whole-club or whole-tournament Off switch overrides every table inside it immediately upon migration install without requiring an engine cutover first.
   - Adds `ServerTableEngineBase.playerHudTournamentId()` and updates `GameServer.playerHudTable` (`hudSwitchKey = engine.playerHudCashGameId() ?? engine.playerHudTournamentId() ?? tableId`).
   - Wires `"Allow Smarter HUD In This Club"` on `ClubSettingsPage.tsx` (owner/co-owner/admin), `"Allow Smarter HUD In This Tournament"` on `CreateTournamentModal.tsx`, and extends `PlayerHudSwitchField` on `GameManagementPage.tsx` to both `table` and `tournament` kinds.

2. **Operator Rollback Plan & Law (`docs/player-hud/ROLLBACK.md` + `tests/the-hud-rollback-plan-matches-the-code.law.test.ts`):**
   - Documents the ~30-second soft turn-off (`playerHud.rollout = 0` via `fn_ca_engine_runtime_settings_publish` under `pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'))`), the mandatory pre-rollback key-withdrawal rule (`- 'playerHud.rollout' - 'playerHud.integrityPublish'` verified via `[EngineRuntimeSettings] version N accepted` before rolling back to any image prior to key registration), and emergency host hard-off `PLAYER_VIP_HUD=off`.
   - Law test + `docs/laws.d/the-hud-rollback-plan-matches-the-code.md` pin every setting key, SQL identifier, log witness, and environment constant against live engine source.

3. **Live Spectator Gate Verifier (`scripts/ops/verify-hud-spectator-gate.mjs` + `tests/unit/verifyHudSpectatorGate.test.ts`):**
   - Read-only CLI and module probing `POST /hud/table`, `POST /hud/player`, and `POST /hud/me` for unauthenticated callers, malformed bearer tokens, and optional `--spectator-token` + `--table-id` watching-only callers without logging any token.
   - Executed live against `https://engine.smarter.poker` (`2026-12-06T00:36:57.504Z` UTC: 6/6 PASS, HTTP 404, `seats=0, groups=0`) and recorded in `docs/player-hud/OWNER-VERIFICATION.md` alongside the mandatory pre-rollout-2 `--spectator-token` check.

4. **Default-OFF Integrity Event Sink & Operator Anti-Cheat Formatting (`PublicCountEventSink.ts` + `AntiCheatPage.tsx`):**
   - Registers `playerHud.integrityPublish` (`0..1`, compiled default `0` OFF) in `server/src/engine/runtimeSettings/registry.ts` and `compiledDefaultsMatchTheCode.law.test.ts`.
   - Adds `server/src/integrity/PublicCountEventSink.ts` wired into `IntegrityFeed.analyzeAsync`: zero work unless `INTEGRITY_FEED=on`, `playerHud.rollout > 0`, and `playerHud.integrityPublish === 1`; deduplicates at most once per 24 hours per `(user_id, event_type, pair_key)` into `anti_cheat_events` off the settlement path and never throws.
   - Updates `src/utils/antiCheatFlagReason.ts`, `src/pages/AntiCheatPage.tsx`, and `docs/player-hud/INTEGRITY.md` to format `publicCounts.*` reason codes and `play_pattern` / `play_pattern_review` (`Position Uniformity Review`) in Title Case without ever naming simulated account types.
