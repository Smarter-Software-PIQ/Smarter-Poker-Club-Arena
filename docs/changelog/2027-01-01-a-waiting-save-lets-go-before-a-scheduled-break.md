# A waiting save lets go before a scheduled break

Since #15787 a hand the database does not answer waits at its own table. It let
go only when a maintenance break was called, and handing the event on then took
134 seconds. In the rehearsal the restart gate opened 24 seconds into the 4:00 PM
break. A cutover needs it within 15, and the engine before #15787 opened it after
4, because it had given up long before.

The table now stops waiting three minutes before a scheduled last-hand call. The
time comes from `nextMaintenanceAnnouncement`, the schedule the break itself is
called by. A save that starts inside those three minutes gets the ordinary four
attempts, as it did before #15787. If the schedule cannot be read, the call itself
ends the wait, as in #15787.

The let-go can come up to 10 seconds after 3:55, when the current attempt ends. With
the 134 seconds measured, the event is handed on by about 3:57:30, two and a half
minutes before the gate is needed.

An owner window is not known to the engine before it is called. There the call
still ends the wait, so the gate can open late.

Pinned by `server/src/engine/aHandThatCannotBeSavedWaitsAtItsOwnTable.law.test.ts`.
