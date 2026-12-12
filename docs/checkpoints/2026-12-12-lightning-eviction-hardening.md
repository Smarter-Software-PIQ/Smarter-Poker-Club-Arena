# 2026-12-12 — Lightning Seat Eviction, Disconnect Presence, and Hit-and-Run Blind-Off Hardening

## Incident & Live Forensic Evidence

Reported by Dan (2026-12-12 15:26 America/Chicago): `solrac719` had been sitting at Seat 1 (`74.86` stack) of `PLO4 0.25/0.50 Lightning Games` for hours with an unchanged stack and was never kicked or removed.

Read-only production forensics (Supabase `kuklfnapbkmacvwxktbh` + `ssh ca-engine` Docker logs, serving engine `c50264f7f3923b4e1b5c0dd664be0b2f1ffd640a`):

- **Player:** `solrac719` (`eb0897c6-837b-438f-99ff-6ec6c1ad8346`, human)
- **Cluster:** `705270cd-03c2-40d9-8749-038f741a295c` (`PLO4 0.25/0.50 Lightning Games`, `cluster_mode = 'lightning'`, epoch `215`)
- **Anchor table & seat:** `d1e28e48-1d30-4f86-a902-305843259ff0`, Seat 1 (`be1c1cbd-b072-4508-a198-495fd37fc544`, occupancy `25df32fe-ada2-4b2c-bb1b-d622ceb2b8e9`, stack `74.86`, `is_sitting_out = false`, `leave_pending = false`, `left_at IS NULL`)
- **Cash session:** `3b553789-3dac-4d97-b9fc-b068c5617715` (`baseline = 60.00`, `hr_hands_required = 10`, `hr_hands_played = 0`, `hr_completed = false`, `hr_blind_off = false`, `hr_started_at = 2026-12-12 02:10:26.735Z` from winning final feeder hand `#62483998` from `53.54` to `74.86`)
- **Pool session:** `b38abaca-0fb5-4b5a-8edb-25d3271081bc` opened at `02:10:33.606Z` by `fn_cash_cluster_commit_lightning` (`must_move` -> `lightning` conversion). For **114.5 minutes** (`02:10:43Z`–`04:05:07Z`), matcher passes continuously reported `WAITING_FOR_RECONNECT` (`DISCONNECTED`) while `disconnected_at` stayed `NULL`. Only the `04:05Z` engine restart triggered boot reconciliation (`reconcileLightningPresence`), stamping `disconnected_at = 04:05:07.289Z`; at `04:08:10.388Z`, `fn_lightning_reap_expired_disconnects` closed the pool session (`exit_reason = 'disconnect_expired'`) with `hr_blind_off = false`.
- **Engine logs:** `1,183` identical retries on the live engine:
  `[ServerTableEngine:d1e28e48-1d30-4f86-a902-305843259ff0] leave for eb0897c6-837b-438f-99ff-6ec6c1ad8346 needs confirmation - 10 hands owed in profit`
- **Cashout receipt:** None for occupancy `25df32fe-ada2-4b2c-bb1b-d622ceb2b8e9`. Zero manual DB patches or runtime edits were made; the seat self-heals automatically through the authoritative doors once deployed.

---

## Fix-by-Fix Root Cause, Proof, and Hardening

### 1. Non-interactive Lightning anchor stand-up omitted `confirmHandCount: true`

- **Owning source:** `server/src/engine/ServerTableEngineDealing.ts` (`standUpPlayersWhosePoolSessionEnded`)
- **Why & how it broke:** `standUpPlayersWhosePoolSessionEnded` was written on 2026-10-24 under the retired time-based stay clock (`stay_remaining_ms`). When PR `#9748` (`c72cb8dda`, 2026-11-06) replaced the stay clock with 10-hands-in-profit Hit-and-Run and added the interactive `opts.confirmHandCount !== true` confirmation gate inside `leaveTable`, `evictExpiredSitOuts` and `HorseSessionRotator`'s mandatory-leave paths were updated, while `standUpPlayersWhosePoolSessionEnded` was missed. Its law test (`aPlayerWhosePoolSessionEndedLeavesItsAnchorSeat.law.test.ts:234-249`) mocked `e.leaveTable` returning `{ code: 'LEAVE_LOCKED', stay_remaining_ms: 60_000 }` instead of exercising the real Hit-and-Run path, so CI stayed green.
- **Root-cause fix:** Pass `confirmHandCount: true` in `this.leaveTable(player.user_id, { occupancyId: occupancy, seatNumber: player.seat_number, confirmHandCount: true })` and log blind-off (`result.held`) vs immediate departure accurately. When hands are owed, `leaveTable` -> `holdLockedLeave` -> `fn_cash_session_set_blind_off(..., true)` -> `fn_lightning_pool_enter` blinds off the owed hands and `releaseLeavesHeldByClock` cashes out to the club wallet with a receipt.
- **Sibling paths audited:** Inspected every `.leaveTable(` caller in `server/src/`:
  - `handlers/leaveOccupancy.ts`: interactive browser prompt (correctly forwards client `confirmHandCount`).
  - `handlers/admin.ts` & `ServerTableEngineSeating.closeOperatorCashAtBoundary`: `forced: true`.
  - `HorseSessionRotator.ts` (all 7 call sites): voluntary rotation paths intentionally defer to play out hands; mandatory stand-up paths already pass `...this.confirmIfOwed(...)`.
  - `StableHandExecutor.ts` & `LightningBankTheWinDoor.ts`: intentional voluntary stand-up / already gated on 0 owed hands by `fn_lightning_bank_the_win_reading`.
- **Fails-before / passes-after proof:** On `origin/main` (`77ed6d93505`), the real-`leaveTable` test in `server/src/engine/aPlayerWhosePoolSessionEndedLeavesItsAnchorSeat.law.test.ts` (human `solrac719` shape + horse twin) failed because `leaveTable` returned `LEAVE_LOCKED` (`needs_confirmation: true`) without entering blind-off; with the fix, both pass (`setCashSessionBlindOff(..., true)`, `leaveHeldByClock` set, `leave_blind_off` emitted, `poolEndedSince` cleared).
- **Permanent hardening:** Updated `server/src/engine/aPlayerWhosePoolSessionEndedLeavesItsAnchorSeat.law.test.ts` (source pin + real-`leaveTable` human/horse tests) and pinned in `tests/a-lightning-disconnect-or-sitout-never-strands-an-owed-seat.law.test.ts`.

### 2. Disconnect reaper & RG waiver ignored unconfirmed owed sessions

- **Owning source:** `supabase/migrations/20261212214541_lightning_disconnect_reaper_and_blind_off_complete_owed_seat.sql` (`public.fn_lightning_reap_expired_disconnects`, `public.fn_lightning_blind_off_waive`, `public.fn_lightning_request_room_departure`)
- **Why & how it broke:**
  - `20261109224717` (`fn_lightning_reap_expired_disconnects`) and `20261114220925` passed `p_confirmed_only = (s.stop_requested_at IS NULL OR coalesce(s.rg_refused, false))` into `fn_lightning_hands_owed`. When `cs.hr_blind_off = false`, `fn_lightning_hands_owed(..., true)` returned `0`:
    - **2A:** An expired disconnect owing hands was closed (`disconnect_expired`) instead of transitioning into blind-off, relying on the broken anchor stand-up loop (Bug 1).
    - **2B:** An RG-excluded player owing unconfirmed hands never called `fn_lightning_blind_off_waive`, and `fn_lightning_blind_off_waive` itself required `AND cs.hr_blind_off`, stranding the anchor seat behind an unplayable Hit-and-Run obligation.
  - Additionally, `fn_lightning_request_room_departure` checked `fn_cash_session_set_blind_off(...) IS DISTINCT FROM true` without allowing an already-`hr_blind_off = true` session (e.g. set by the reaper before a reconnecting client confirms Leave).
- **Root-cause fix:**
  - `fn_lightning_reap_expired_disconnects` now evaluates `v_owed := public.fn_lightning_hands_owed(s.id, false)` and sorts its locked `FOR UPDATE OF ps SKIP LOCKED` batch in ascending `(batch.player_id, batch.id)` order before updating `cash_player_session` (matching `fn_cash_session_evaluate`, `20261123024428`, preventing multi-row `40P01` deadlocks). When `v_owed > 0 AND NOT coalesce(s.rg_refused, false)`:
    - If disconnect expired (`disconnected_at + timeout_ms <= p_now`) and not platform-frozen, flips `cash_player_session.hr_blind_off = true` and ensures an open pool slot via `fn_lightning_pool_slot_open(s.id, p_now)` so the pool immediately deals out the owed hands (zero `table_seats`/`tables` locks taken under `FOR UPDATE OF ps`).
    - If `stop_requested_at IS NOT NULL` without an expired disconnect, clears only `stop_requested_at = NULL`, preserving live-player Stay/Leave choice (`scoped-room-leave.sql` line 144).
  - When `v_owed > 0` and `rg_refused = true`, calls `fn_lightning_blind_off_waive(..., 'rg_limit')`.
  - `fn_lightning_blind_off_waive` accepts `AND (cs.hr_blind_off OR (p_reason = 'rg_limit' AND (public.fn_rg_require_not_excluded(p_player_id) ->> 'ok')::boolean IS DISTINCT FROM true))` so the Hit-and-Run non-waiver invariant is self-enforcing at the DB boundary.
  - `fn_lightning_request_room_departure` acquires `tables FOR NO KEY UPDATE` before `table_seats FOR UPDATE` and accepts an already-confirmed `hr_blind_off = true` row on the open cash session idempotently.
- **Exact pre-image / post-image MD5s (PostgreSQL 17):**
  - `fn_lightning_reap_expired_disconnects`: `b67cfe644e7b263135dadc90d37e2d03` -> `9a4f520e526e798228b67e504071107b` (`prosecdef = false`, `service_role` only)
  - `fn_lightning_blind_off_waive`: `f9a7f27112b3ff85eb4ed9e390184e1f` -> `f2093cab9c8d670f0235db6795b3d43c` (`prosecdef = true`, `service_role` only)
  - `fn_lightning_request_room_departure`: `0922d5637131d513b9699a40ab60e68d` -> `a9b2dff015562f77a0cc470427b032f3` (`prosecdef = true`, `service_role` only)
- **Fails-before / passes-after proof:** Isolated PostgreSQL 17 execution via `scripts/qualify-lightning-blind-off.mjs` + `scripts/qualification/lightning-blind-off/disconnect-and-sitout-owed.sql` reproduced `D1 STRAND REPRODUCED`, `D3 STRAND REPRODUCED`, and `D6 STRAND REPRODUCED` on the exact production pre-images, and proved `D1 COMPLETES`, `D2` preserved, `D3`/`D3b` (including non-RG refusal), `D6 COMPLETES`, `D7` ACLs/`prosecdef`, `@live-proof` MD5s, duplicate-install refusal (`LIGHTNING_EVICTION_PREIMAGE_DRIFTED`), all 4 inline `@probe-for` probes, and two deterministic 2-connection lock-order / zero-deadlock proofs (`L1` reaper vs `fn_cash_session_set_blind_off`; `L2` multi-row reaper batch vs `fn_cash_session_evaluate`) after `20261212214541`.
- **Permanent hardening:** Executed in CI via `scripts/qualify-lightning-blind-off.mjs` (`lightning-hand-counts-every-player-dealt-in.yml`) and pinned against future migration regressions in `tests/a-lightning-disconnect-or-sitout-never-strands-an-owed-seat.law.test.ts`.

### 3. Absent anchor seats with no room socket stayed unstamped (`disconnected_at IS NULL`) until engine restart

- **Owning source:**
  - `server/src/services/supabase/lightningAnchor.ts` (`lightningUnstampedPoolSessions`)
  - `server/src/lightning/LightningEngineInputDevice.ts` (`setLightningAnchorAbsenceSink`, `isLightningPlayerConnectedAnywhere`, `reportLightningAnchorPlayerAbsent`)
  - `server/src/lightning/LightningRegistry.ts` (`isPlayerConnectedAnywhere`, `engineAnchorPlayerAbsent`)
  - `server/src/GameServer.ts` (boot wiring + shutdown unwiring)
  - `server/src/engine/ServerTableEngineBase.ts` & `server/src/engine/ServerTableEngineDealing.ts` (`reportAbsentLightningPlayersWithoutSocket`)
- **Why & how it broke:** `LightningRegistry.disconnect()` was the only runtime caller of `lightningPresenceReporter.disconnected()`, firing exclusively on a Lightning room WS closing `1 -> 0` (and suppressing even that while an anchor socket was still connected). `reconcileLightningPresence()` runs only once 30s after engine boot. Four live paths therefore left an absent player with `disconnected_at IS NULL` until the next restart: (A) `must_move` -> `lightning` conversion without subscribing to the room (`solrac719`: 114.5 min), (B) buying into Lightning and closing before opening the room, (C) closing the room WS while the anchor WS was open and then dropping the anchor WS, and (D) a dropped `fn_lightning_presence_report` RPC (whose disconnects are intentionally not retried by `LightningPresenceReporter`).
- **Root-cause fix:** Symmetric with `reportHorsesTheEngineHeartbeatKeepsHere`, `passWhileDealingHalted` now runs `reportAbsentLightningPlayersWithoutSocket()` (every 15s, zero `is_horse` branch per CLAUDE.md 10.5). It synchronously filters out every connected, blinded-off, sat-out, leaving, busted, or anywhere-connected (including live room sockets whose `clusterId` lookup is still in flight / `null` — fail-closed) player — causing **zero DB reads in steady state** — and only for remaining absent candidates reads `lightningUnstampedPoolSessions` (active `'lightning'` clusters only, fail-closed on error), re-verifies post-await state, and reports `disconnected` through the same `LightningPresenceReporter` a closing room socket uses.
- **Fails-before / passes-after proof:** `server/src/engine/aLightningAnchorReportsAbsentPlayersWithoutRoomSocket.law.test.ts` failed on `77ed6d93505` (no absence hook or read existed) and passed 12/12 tests with the fix (all 4 absence paths, human + horse twins, and all 8 fail-closed / zero-DB-read safety invariants including unknown-cluster live room sockets).
- **Permanent hardening:** `server/src/engine/aLightningAnchorReportsAbsentPlayersWithoutRoomSocket.law.test.ts` + `tests/a-lightning-disconnect-or-sitout-never-strands-an-owed-seat.law.test.ts`.

### 4. Sat-out Lightning anchor seat owing Hit-and-Run hands deadlocked on sit-out eviction

- **Owning source:**
  - `supabase/migrations/20261212214541_lightning_disconnect_reaper_and_blind_off_complete_owed_seat.sql` (`public.fn_cash_session_set_blind_off`: `b77ea955a7a7051e8dc66bcfc21412ea` -> `4b3dca348ecb107fedb9f135b1930d23`)
  - `server/src/engine/ServerTableEngineSeating.ts` (`holdLockedLeave`, `adoptLightningBlindOff`, `withdrawBlindOff`)
  - `server/src/engine/ServerTableEngineBase.ts` (`evictExpiredSitOuts`, `restoreBlindOffFromSessions`, `syncLightningBlindOffToDb`)
- **Why & how it broke:**
  - A seat that sat out before owing Hit-and-Run hands (e.g. sat out mid-hand and won the hand, or sat out before conversion) retained `table_seats.is_sitting_out = true` and `DisconnectEngine` sit-out.
  - When the 5-minute sit-out clock fired (`standUpExpiredLightningSitOuts` -> `evictExpiredSitOuts`), `evictExpiredSitOuts` checked `leaveLock` against stale `seated.stack` instead of `handCountStack`, and when it did call `holdLockedLeave`, neither `holdLockedLeave` nor `fn_cash_session_set_blind_off` cleared `is_sitting_out = false`. `fn_lightning_pool_enter` then returned `NULL` (`fn_lightning_anchor_is_live_eligible` requires `is_sitting_out = false`) and `fn_lightning_player_legality` refused `SITTING_OUT` before checking `hr_blind_off`.
  - Additionally, if `fn_lightning_reap_expired_disconnects` flipped `hr_blind_off = true` on a sat-out seat at 3 min before the 5-min sit-out clock expired, `evictExpiredSitOuts` skipped `!isBlindedOff(id)` while the matcher still refused `SITTING_OUT`.
- **Root-cause fix:**
  - `fn_cash_session_set_blind_off` enforces the strict total lock order `tables FOR NO KEY UPDATE -> table_seats FOR UPDATE -> lightning_pool_session FOR UPDATE -> cash_player_session` (preventing both `zz_note_human_seat_seen` cycles and AB/BA deadlocks against `fn_lightning_reap_expired_disconnects`), clears `is_sitting_out = false, status = 'active'` on a non-`leave_pending` Lightning seat ONLY when an open cash session is actually blinded off, and calls `fn_lightning_pool_enter`.
  - `holdLockedLeave` and `adoptLightningBlindOff` clear in-memory sit-out (`disconnectEngine.sitBack` + `seat.is_sitting_out = false`) when `isLightningAnchorNow()` is true (leaving classic cash tables untouched), and `syncLightningBlindOffToDb` tracks `lightningBlindOffDbSyncPending` so any maintenance-freeze deferral or transient `setCashSessionBlindOff` failure is automatically retried on the next un-frozen `restoreBlindOffFromSessions` pass (even when `leaveHeldByClock` already holds the seat).
  - `evictExpiredSitOuts` refreshes continuity on a Lightning anchor and judges `leaveLock` against `this.handCountStack(userId, seated.stack)`.
- **Fails-before / passes-after proof:**
  - Database (`D4`, `D4b`, `D5`, `L1` in `qualify-lightning-blind-off.mjs`): `D4 STRAND REPRODUCED` before `20261212214541` -> `D4 COMPLETES`, `D4b` no-open-session refusal, `D5` classic table preserved, and `L1` 2-connection zero-deadlock proof after.
  - Engine (`server/src/engine/aSatOutLightningSeatOwingHandsEntersBlindOff.law.test.ts`): 11/11 passed (human + horse twins for sit-out eviction, restore reconciliation, freeze->thaw recovery, transient RPC failure retry, `adoptLightningBlindOff` sit-out clearing, and classic table non-interference).
- **Permanent hardening:** `server/src/engine/aSatOutLightningSeatOwingHandsEntersBlindOff.law.test.ts`, `scripts/qualify-lightning-blind-off.mjs` (`D4`/`D5`), and `tests/a-lightning-disconnect-or-sitout-never-strands-an-owed-seat.law.test.ts`.
