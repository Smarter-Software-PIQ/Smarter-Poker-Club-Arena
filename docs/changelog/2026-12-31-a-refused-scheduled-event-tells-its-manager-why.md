# A Refused Scheduled Event Tells Its Manager Why

On December 30 a standalone club's owner saved a second daily event. It was
refused every minute for hours, the server called it "already live", and nobody
in the club was told. That one cause was fixed the same night. Every other
refusal was still silent.

Now the people who manage a schedule (club owner, co-owner or admin; union owner
or admin for a union schedule) see "Events Not On The Board" on their Tournaments
page, with the event, its start and one plain sentence saying why. Players see
nothing, and the server refuses to answer them.

It goes away by itself when the event is created, or when the schedule is edited,
switched off or deleted. A schedule standing down for its own event is normal
and is never shown. A short platform pause is shown only if the event is less
than an hour away. No new push notification was added.

The game server writes a reason once, and again only when it changes. It starts
writing at its next release; until then the page shows nothing.

Proof: `server/src/services/scheduleRefusals.test.ts`,
`tests/unit/aRefusedScheduleTellsItsManager.pg.test.ts` (real PostgreSQL) and
`tests/components/scheduleRefusalNotice.test.tsx`.

The first download had also reached 321 kB on main, one over its 320 kB limit, so
every client change was refused. The waiting list banner now loads just after the
first screen, together with the listener that feeds it (319 kB).
