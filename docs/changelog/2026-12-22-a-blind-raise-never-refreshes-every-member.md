# A Blind Raise Never Refreshes Every Member (2026-12-22)

## What Players Saw

The Nightly 35K `c3b9a460` (90 tables, 774 players) stopped dealing from about 20:22 to 20:26 Chicago. The Morning Free Buy `a977ebe2` stopped the same way at 09:28. Both followed a blind raise. Cash games kept dealing.

This is not the refusal #14040 fixed. That one logs `sqlstate=55000`; this one logs `sqlstate=unknown`, on many tables within about a second.

## Why

1. `fn_publish_tournament_blind_level` takes the event's settlement lane exclusively and rewrites `tables.stakes` on every table of the event. Every hand save of the event shares that lane.
2. The `member_record_table` trigger read the stakes text as a change to each seated member's record and signalled every one of them, one at a time, inside that transaction.
3. #13921 (merged 2026-12-22 04:10 UTC) added an owner wallet snapshot to each signal. Statement timeouts on the blind publication: 0 in the 24 hours before, 12 in the 23 hours after.
4. A timed out raise is sent again one second later and takes the lane again. After about 35 s of that, 27 tables could not prove their hand saves, and the event was handed to a successor.

PostgreSQL logged the raise as the holder of the advisory lock, and its cancelled statement inside `fn_publish_member_record_topic`. The next level, which did succeed, took 7.7 s of the 8 s limit.

## The Change

`fn_publish_member_record_context` returns without a signal when only the stakes of a tournament table changed. No member record shows a table's stakes. Cash stakes and every other table change signal as before. No engine or client change.

## Proof

Local PostgreSQL 16 with 90 tournament tables of 8 seats and one cash table: a blind raise sends 0 signals, a cash stakes change 8, a status change 720, a raise with a rename 720, a changed tournament link 8, and a club rename all 5 members. `tests/a-blind-raise-never-refreshes-every-member.law.test.ts` pins the rule in the newest definition.

After install, the mean and maximum time of `fn_publish_tournament_blind_level` in a field of this size, and no `Tournament.blind_transition_failed` on the engine, are the live proof.

## Install

Installed directly under the outage exception, with the reason in `ca_break_window_migration_overrides`, because level 9 of the same event took 8.0 s. The merge sends the same file, which changes nothing the second time and records its version.

## Not Changed

The member signal functions keep a growing list in a transaction setting, which costs more with every member signalled. Other statements that touch many members at once still pay that.
