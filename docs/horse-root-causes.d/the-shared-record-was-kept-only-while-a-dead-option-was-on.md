---
group: Process Defects Found On The Way
options: [opponentRecordIsOnePerPlayer]
kind: process
guards: [server/src/services/theSharedRecordIsKeptWheneverTheStoreRuns.law.test.ts]
---

### The shared record of a player was kept only while a dead option was on (found and repaired 2026-12-27 by PLO lead-28 worker shm-store, shared memory swarm)

- Symptom: owner, Dec 27 3:43 PM: the shared memory "never is" fixed. One player's 107 heads-up matches against 48 different Horses read as if every match were his first: the decision record's `or` (the deciding Horse's own view) was 0 or 1 at the first decision of 102 of 107 matches.
- What was true underneath (measured Dec 27, read-only): the platform's lifetime record of him WAS warm on the engine at the first decision of 115 of 115 of his matches and tables (`kh` 764 to 813 hands in 4-card Omaha that afternoon). Three things kept it from any Horse:
  - the record's by-situation part (`profile.orec`: cash or tournament, heads-up, short or full, table or Lightning; lifetime counts and the last 64 hands; style, shown-bet and wager cells) was written only while `opponentRecordIsOnePerPlayer` was not off (`OpponentHudStore.setRecordReason` called `setOpponentRecordSections`). That option failed its grade on Dec 5 and has had no switch row since: 0 of 3,957 stored profiles held a section;
  - the carry of the record to the deciding worker (`opponentRecordSnapshotField`) is gated on that same option, so no worker was handed it;
  - the stored decision record said what the engine held (`kh`) and what the Horse's own view held (`or`), never what the worker received, so "the record was there and nobody was handed it" could not be read from any file.
- How it got there: the record and its first reader shipped as ONE option (#12717). When the reader failed, the store's contents went off with it. Later work measured `or` and concluded the Horses knew nothing, three times.
- Fix (no decision changes): the sections follow the store's own arming (`applyArming`): any reason that keeps the profiles (the lifetime HUD option, the player HUD) keeps the record. The carry has its own list, `OPPONENT_RECORD_CONSUMERS`: a reader of the shared record is added there by name and reads through `OpponentRecordDecision`, never a store of its own. The decision record gains `rk` ([seat, exact, other contexts, other games] the worker received; -1 = listed cold; absent = no packet). The operator backfill (`server/scripts/opponent-hud-build.ts --sections`) builds profiles with their sections.
- Guard: `server/src/services/theSharedRecordIsKeptWheneverTheStoreRuns.law.test.ts` (with only the lifetime HUD armed every accepted hand is filed into its context section: fails on the old code; no packet without a consumer; the HUD packet byte-identical with and without the sections; `rk` from the real packet through the core and the stored entry).
- Gap (open): hands played before this release are in no section until the backfill runs, and the backfill keeps a stored row that holds more hands than it read (every Horse: hands with no person are purged after 7 days), so those rows fill forward only. Each record now keeps a `since` mark (the earliest hand its sections hold) so that a merge can add only the older hands to a live row; that merge is a separate change. Hand history records a hand's speed (table or Lightning) only from about 2026-11-08, so at most about 7 weeks of older hands can ever be filed by situation; lifetime totals are unaffected.
- Gap (open): 6-card Omaha has a stored profile and no read family; no decision reads the record until a consumer is listed.
