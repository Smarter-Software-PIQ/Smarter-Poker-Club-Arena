---
group: Records
options: [omahaRiverBluffRollIsPriced, holdemTournamentIcmCacheIsTableShared]
guards: [anOffHorseOptionStatesWhy.law.test.ts]
---

### An off option did not say why (PR pending, offaudit27 2026-12-23)

- Symptom: asked on 2026-12-23 to validate and turn on every option that was off, nobody could list them with a reason. 333 registered options were not on: 32 off rows, 2 in watch-only, 299 with no row. 50 had no authority file. Two that had been switched off after a failure still claimed "Evidence MET", the words the switch tool reads before it allows an `on`.
- Why and how: the authority file was only ever required to argue for a switch-on. A grade that failed, a watch-only trial that ended or an owner order was written in the switch row's note, in a lane's state file or in a pull request, and the file kept the claim it had. An option that was merged off and never graded left no trace at all.
- Fix: every option that is not on carries one `- Off status:` line in its authority file (`scripts/ops/horse-option-off-status-lib.mjs`): dead, booked with a date, owner hold, needs a test, or acts with its parent, each with the reason. The two stale claims now say what replaced them. The records PR that follows a switch-off adds the line when the file has none.
- Guard: `anOffHorseOptionStatesWhy.law.test.ts` fails on a missing file or line, a reason left out, a booking with no real date, a dead option that still claims "Evidence MET", a successor that is not registered, and a locked failure presented as waiting. `scripts/ops/horse-option-off-status.mjs` lists the bookings whose date has passed.
- Gap (open): the law cannot tell whether a reason is true, only that one is stated. An overdue booking is reported by the script, not by the law, because a law that fails when a day passes would block every pull request.
