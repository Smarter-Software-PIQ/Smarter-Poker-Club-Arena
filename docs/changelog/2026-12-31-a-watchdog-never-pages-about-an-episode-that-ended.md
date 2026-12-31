# A watchdog never pages about an episode that ended

On December 31 the owner was paged "tournament frozen" for PLO4 Heads-Up 2, an
event that had already finished and paid. That bug is fixed in its own change.
This one fixes three more watchdogs an audit found with the same fault: each
kept talking about something that was already over.

## 1. "A rebuild cannot cure it", said about a rebuild that did

When a tournament deals nothing for fifteen live minutes the engine rebuilds
its manager. If it is still dark thirty minutes after that rebuild, the owner
gets a critical page: a rebuild cannot cure it, read the engine log.

The engine remembered each rebuild for six hours and paged whenever the event
was dark and a remembered rebuild existed. It never asked whether the event
had recovered in between. A tournament that went dark at 20:00, was rebuilt,
dealt normally from 20:02 and went dark again at 23:00 was paged on the first
check as incurable, naming the 20:00 rebuild, before any rebuild had been
tried for the new stall.

Now a rebuild only counts for the dark spell it was made in. A new dark spell
gets its own rebuild first, under the same thirty minute spacing. If that one
does not cure it, the page goes out and names that rebuild. An event that only
dropped off the dark list for a break, without dealing a card, is still the
same spell and still pages.

## 2. "Is RUNNING", said without having read the board

When the engine cannot resume a RUNNING tournament for ten minutes it pages a
critical financial alert that says the event is RUNNING with no dealer. The
only thing that clears an event from that list is a good read of the RUNNING
board. While that read was failing, an event that had finished or been
cancelled stayed on the list and could be paged again as RUNNING.

Now the page only goes out when the board was read within the last two
minutes (it is read every five seconds when healthy). Nothing is forgotten
while the board is unreadable: the first good read clears what ended and pages
what is still waiting. A failing board read has its own report.

## 3. A slow-break warning that outlived its tournament

The engine publishes how long the slowest tournament took to finish its last
hand before the hourly break, and a warning fires above four minutes. The
number was only cleared when a tournament of a later break reported. If the
slow tournament completed and the next breaks had no tournaments, the warning
stayed on.

Now the number is cleared the moment the next break is called, whether or not
any tournament is in it.

## Looked at, and left unchanged

The audit also asked whether stopped table engines can be counted as stalled
tables. They can: when a tournament manager's stop fails partway, its table
engines are already stopped but stay registered, and the stall gauges count
them from the seats they last held. That was left unchanged here on purpose.
Leaving out every stopped engine would also silence tables of a tournament
that is still RUNNING and has no dealer, and no other alert rule covers those
once they have started. The exact fix needs the "finish is committed" answer
that the PLO4 Heads-Up 2 change adds, so it follows that change.

## Where

- `server/src/GameServer.ts`: `rebuildManagersOfDarkTournaments`,
  `pageLongFailingResumes`, `beginBreakLastHandWait`
- `server/src/tournamentResumeBudget.ts`: `RunningResumeCooldowns.settle`,
  `lastSettledAtMs`
- Tests: `server/src/aDarkEventGetsItsManagerRebuilt.law.test.ts`,
  `server/src/BreakLastHandWaitMetric.test.ts`

These are engine changes. They reach production with the next engine release.
