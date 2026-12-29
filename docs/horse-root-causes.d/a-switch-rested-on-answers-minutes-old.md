---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/unit/horseOptionSwitchRereadsBeforeTheWrite.test.ts]
---

### A Switch Rested On Answers Minutes Old (shm-store4, 2026-12-28)

- Symptom: none seen; found by the lead's question while check 13 was repaired. `set` reads the switch table, the serving build, the engine's health, the maintenance state and the clock, then runs the tests that read the switch snapshot, then writes. With a mocked database: 9 reads before the tests, 0 after them.
- Why and how it got there: check 13 (#14269, 2026-12-24) was added behind every other check, when it took 34 s. It takes minutes now and may take ten. Nobody asked what a long step in the middle does to the answers in front of it: another lane can switch, a release can go live, and a release window can open while the tests run, and the write would not know.
- Fix: check 14 (`scripts/ops/horse-option-switch-reread.mjs`), for `shadow`, `on_shadow` and `on`. Before the tests the tool says how long they take, and it does not start them when a window it already refuses opens before their expected end plus five minutes. After they pass, every read and every rule of the preflight runs once more on a fresh clock. It refuses when a rule now fails, when a switch row, the serving build or the evidence file differs from the first reading (each named, old and new), and when the second reading failed or does not say what it must.
- `off` and every rollback run no reader, so neither part is asked of them: one reading, then the write, as before. Off is the brake.
- Guard: `horseOptionSwitchRereadsBeforeTheWrite` runs the real command line on a database that changes while the readers run: nine kinds of change or failure, each refused with nothing written; nothing changed is written; off and rollback make exactly the reads they made before.
- Gap (open): between the second reading and the write the tool still reads the pickup baseline and has the database read the authority file. That is seconds, and the database makes its own checks at the write.
- Gap (open): a maintenance window that exists only in the database is seen when it is open, by either reading, and not ahead of time; the file of owner windows and the hourly and daily windows are looked at ahead.
