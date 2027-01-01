---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/services/aDailyCutoverSharedMemoryStaysWarmAndBounded.law.test.ts,
    server/src/services/OpponentHudBootFamilies.test.ts,
    server/src/services/OpponentHudStoreMultiProcess.test.ts,
  ]
---

### A daily engine cutover needs a full-day boot window, instant departure flush, and 15-second seat-arrival freshness (found and repaired 2027-01-01 by PLO-OWNER lead-29)

- Symptom: moving engine cutovers from every 3 hours to once every 24 hours exposed three cold-start and cross-process staleness gaps against the owner requirement that Shared Memory work from Hand #1 without waiting 30 minutes after a player sits down, busts a Sit & Go, or hops tables:
  - `HUD_BOOT_WINDOW_MS` in `server/src/services/OpponentHudStore.ts` was `6 * 3600 * 1000` (6 hours), sized for the old 3-hour cutover cadence. Any player whose last persisted activity was 7 to 24 hours before the daily cutover was skipped by boot pre-warm and started Hand #1 cold (`null`);
  - `bootFamilies()` only returned `['plo4', 'plo5']` or `['plo4', 'plo5', 'nlh']` (missing `'nlh'` when only `shownJamConsumer()` was active, and never pre-warming `'plo6'` even when `sixCardRecordOn() && keeps('plo6')`);
  - `HUD_PERSIST_MS` (`30 * 60_000`, 30 minutes) left dirty in-memory profiles unsaved in `opponent_hud_profiles` for up to 30 minutes after a player left a cash table, moved tables, busted a tournament or Heads-Up Sit & Go, or exited a Lightning pool, and `warm()` only re-read clean cached profiles from storage after `HUD_REFRESH_MS` (30 minutes) even on seat-arrival events (`'sit'`, `'move'`, `'lightning'`).
- Why and how it got there: `OpponentHudStore` originally shipped under the 3-hour engine cutover schedule (#11680, 2026-11-20), where a 6-hour boot window covered two consecutive 3-hour cycles and a single-process 30-minute write/refresh interval hid departure persistence delays inside one process. When six-card Omaha (`plo6`, #14505, 2026-12-25) and the shown re-jam consumer (#14512, 2026-12-25) were added later, `bootFamilies()` was not widened for them.
- Fix (100% hard-coded in authoritative source, zero flag-off decision changes):
  - Widened `HUD_BOOT_WINDOW_MS` to `26 * 3600 * 1000` (26 hours: full 24-hour daily cutover span plus 2-hour overlap margin) and updated `bootFamilies()` in `server/src/services/OpponentHudStore.ts` so `plo4` and `plo5` always pre-warm, `nlh` pre-warms whenever `recordOn() || anyNlhConsumer() || shownJamConsumer()`, and `plo6` pre-warms on its own independent chain whenever `sixCardRecordOn() && keeps('plo6')`;
  - Added `OpponentHudStore.persistPlayers(userIds, family)` and `flushOpponentHudPlayers(userIds, variant)` sharing `persistOnce`'s exact `rev` compare-and-swap and `reloadMerge` conflict-resolution path via optional `onlyKeys` filtering (coalescing same-tick departures into one batch, serializing with full `persist()` passes, and never advancing `#sync` on a partial flush), wired at authoritative seat departures in `server/src/engine/ServerTableEngineBase.ts` (`adoptSeatRoster`, `forgetTimeBank`, and post-settlement `performStop`) and Lightning room exits in `server/src/lightning/LightningRegistry.ts`;
  - Added `HUD_SEAT_ARRIVAL_REFRESH_MS = 15_000` in `server/src/services/OpponentHudStore.ts` so `warm()` re-reads clean cached profiles older than 15 seconds on `'sit'`, `'move'`, and `'lightning'` arrivals while preserving `HUD_REFRESH_MS` (30 minutes) on `'hand'`, `'decision'`, `'boot'`, and `'hud'`.
- Guard: `server/src/services/aDailyCutoverSharedMemoryStaysWarmAndBounded.law.test.ts` (pins the 26-hour 4-family independent boot pre-warm for players active 23h59m earlier, immediate non-blocking departure persistence without premature `#sync` advance, 15-second seat-arrival cross-process `rev` merge, strict memory bounds across a deterministic 100,000-hand / 8,000-player 24-hour continuous soak, and zero DB calls with byte-identical `{}` snapshots when unarmed), together with `server/src/services/OpponentHudBootFamilies.test.ts` and `server/src/services/OpponentHudStoreMultiProcess.test.ts`.
