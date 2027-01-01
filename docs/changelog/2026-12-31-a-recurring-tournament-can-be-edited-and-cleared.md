# A Recurring Tournament Can Be Edited, And Its Empty Events Cleared

**What was wrong.** A club or union could only switch a recurring tournament off and build it again to change its days or times. Switching one off left every posted event on the board, to be cancelled one at a time. On the Union page the list was also hidden from union admins, whom the server has always allowed.

**Why.** The Union page's manager was built with an on and off switch only. The database could already edit a schedule and could already close an empty event; no screen asked it to.

**Fix.** One list, `RecurringSchedules`, serves standalone clubs and unions. Its managers edit days, times, the repeat interval and the time zone in place. After a schedule is switched off, or an edit leaves events behind, the manager is offered the removal of posted events nobody has entered. Each goes through the game manager's own close command, which locks the event and refuses one with an entry, so a player who enters first always stays. A removed event does not come back. The fixed daily board stays locked.

**Two traps, both pinned.** The server reads an update without `active` as "on", so an edit always sends the schedule's own state. The engine moves a posted event by itself when each start time was swapped for another, so those are never offered for removal.

**Not offered: the name.** Events take their name from the stored settings, so a rename would have to write the whole settings back and could undo an artwork change made since the page opened.

**Cannot come back.** `clubRecurringSchedules.test.tsx`, and the Union page pin.
