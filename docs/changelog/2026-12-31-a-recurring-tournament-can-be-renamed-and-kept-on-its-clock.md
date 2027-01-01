# A Recurring Tournament Can Be Renamed, And Kept On Its Owner's Clock

**What was wrong.** A club or union could not rename a recurring tournament. One saved in UTC moved an hour on every player's clock at each daylight-saving change, and only retyping its days and times by hand could stop that.

**Why.** An event is posted under the name inside the schedule's settings, while the schedule has a name of its own. The only server door took the whole settings, so a rename from an older page could have undone a newer artwork change, and #15488 left it out. The UTC schedules were made while a hand-set switch held new ones on UTC; #15497 removed the switch and left the saved schedules as they were.

**Rename.** `fn_rename_tournament_schedule` changes the name in both places at once, from the row as it is, under the authority that already governs the schedule. Satellites find their event by the schedule's name, so the ones that feed it follow in the same change; otherwise they would have stopped without a word. The form keeps the Create Tournament form's 44 character limit and duplicate check. Events already on the board keep the name players registered under, and the form says so.

**Keep On My Clock.** One tap moves a UTC schedule to the owner's zone at the times its players see now. The list shows the result before the tap. When its times fall on different days on that clock, one schedule cannot say it, so it is refused in words and Edit is named. Nothing moves without a tap, an off schedule stays off, and the hours rule is the server's as before.

**A fault found on the way.** The engine knows a posted event by its date and time as written on the schedule's clock. Any zone change, the Edit form's included, made every posted event unknown: the engine would have posted it a second time once it started, and an event the owner had removed would have come back. A trigger now writes the new spelling when the same start still runs.

**Known limit.** An event posted for a date beyond a daylight-saving change keeps the start time it was posted with.

**Cannot come back.** `aRecurringTournamentCanBeRenamed.pg.test.ts` asks the engine's own date code, on real PostgreSQL, whether anything would be posted twice. `scheduleOnTheOwnersClock.test.ts` and `recurringScheduleNameAndClock.test.tsx` pin the conversion and the screen.
