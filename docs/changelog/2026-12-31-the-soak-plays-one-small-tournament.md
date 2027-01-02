# The Soak Plays One Small Tournament, And Only Watches It (December 31, 2026)

All times America/Chicago.

## What Broke

On December 30 an 83-table tournament was restarted in a loop for forty minutes (`docs/changelog/2026-12-30-nightly-35k-restart-loop.md`). The release that served it, `2216a34965b8`, had a Backup certificate. That certificate had never seen a tournament hand: 313 soak hands, all cash, `tournamentJudgedSamples: 0`. The seed copies cash tables and tournament schedules only, and the step named tournament freeze qualification is unit tests and Postgres probes. Nothing in certification deals a tournament.

## Change

Every certification now plays one real multi-table tournament inside the 15 minute soak it already runs, at no added time (`server/standby/standby-trials.sh`, `soak_tournament_start` and `soak_tournament_observe`; wired into `cmd_certify` in `server/standby/standby-engine.sh`).

- **Created through production's doors.** `fn_create_tournament` as the person who may create the chosen house board's games, then `fn_register_horse_for_tournament` for sixty horses that sit nowhere and can pay, one short transaction each. No row of the event is written by hand.
- **The shape.** Ten six-handed tables, one chip to enter, no rebuy, no synchronized break, five-minute levels, twenty big blinds for the first level and blinds above every stack from the second. So knockouts, table balancing and table breaking all happen, down to a winner, in about a quarter of an hour. A free event was the first choice and is not possible: the platform makes every free event a Free Buy, which sells rebuys, so nobody would be knocked out. One-minute levels are not possible either: five minutes is the platform's floor.
- **Recorded, never judged.** The certificate gains `tournamentObservation`: tables created and dealt, hands dealt, players who played at more than one table, the longest wait for cards outside a declared break, the longest unrecorded knockout, the engine's "bound lowered" and watchdog hand-off log lines for the event, and how it ended. Nothing in it is read for the verdict.
- **Kept out of the two judges that would grade its hands.** While the soak tournament plays, the hand-gap judge reports cells of kind `tournament` under `observedOnly`, and the latency judge reports the tournament p95 as `tournament_p95_observed`. Neither can refuse or warn. With no soak tournament both judge exactly as before; no certification had ever dealt a tournament hand, so nothing that was judged before is left out.
- **Cleans up.** A started event cannot be cancelled, so it ends by itself (the Backup engine keeps running after a certification). One that never started is cancelled through `atomic_cancel_tournament`, by the end of the soak or by the next run. While an earlier one is still playing the next run adds none and says so.
- **Not a release control.** Only `standby-engine.sh` and `standby-trials.sh` change, the two files every certification already installs from main. `releaseControlChanges()` returns nothing for this change, so merging it stales no certificate. A revert is therefore the off switch, at any minute. (`STANDBY_SOAK_TOURNAMENT=off` in the environment `standby-engine certify` runs in also switches it off, for whoever has a shell on the Backup host.)

## What It Cannot Do Yet

- **Night certifications play none.** A timed event can be created only from 06:00 to 23:00 (`smarter_private.daily_window_policy`). Outside those hours the door refuses and the observation says `not_started`, `create_refused`, `tournament_start_outside_daily_hours`. That is the certifications for the 01:00 and 04:00 cycles and part of the 07:00 one.
- **No forced hand-off.** There is no existing way to make a tournament manager hand an event to a successor on demand. The fault-injection route (`/admin/inject-fault`, `kill_engine`) kills one table engine, which the manager's own recovery replaces; a successor is requested only when that recovery fails for minutes. A forced kill inside the judged soak could also trip the fatal-log and lifecycle gates. Hand-offs are counted if they happen and are not provoked.
- **The engine is shared.** The tournament uses the same event loop, memory and database lanes as the cash tables that are judged. Its own hands are kept out of the judges; its load is not. See the reading guide.

## How To Read The First Runs

`docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`, "The Soak Plays One Small Tournament".

## Proof

- `scripts/ci/test-soak-tournament-on-production-schema.py` on production's own schema (the `window-rehearsal-schema` capture, PostgreSQL 17): created and entered through the doors, refused at night, cleaned up, refunded, and read back. In CI as `.github/workflows/soak-tournament-production-schema.yml`.
- `tests/operations/soak-tournament-observation.py`: the real bash with the database and Docker replaced, 16 tests.
- `tests/the-soak-plays-one-small-tournament-and-only-watches-it.law.test.ts`.
- **Not proved until a real Backup run:** that the candidate engine starts, seats, deals, balances and finishes the event, how long it takes, and what its load does to the judged cash numbers. The Backup harness needs Docker, the standby database stack and an engine image, and cannot run on a workstation or a runner.
