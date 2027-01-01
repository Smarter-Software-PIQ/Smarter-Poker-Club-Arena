# The club certificate runs once every cutover cycle, sealed or not

On January 1, 2027 the 10:00 engine update was refused (receiver run
53159134100: an installed migration had changed after the certification). The
start-to-finish check of a standalone club waited for the Backup of a **sealed**
update, so nothing started it. Refused cycles are ordinary: 6 of the 30 updates
sent since December 28 were.

**Why it was missed.** The trigger named one outcome of a cycle instead of the
cycle. The receiver itself could not be the trigger: it is started with the job
token, and GitHub raises no `workflow_run` for such a run.

**Now** a small job asks, each time the Backup of a sealed update or any Stage run
ends, whether this cycle is owed a certificate (`scripts/ci/club-certificate-due.mjs`):

- sealed: when the Backup after that seal has ended;
- refused: when the receiver run has ended;
- kept serving: ten minutes after the hour, unless the same engine, app and set
  of migrations has already passed;
- never while a receiver run is open, never so late that the certificate could
  still be playing at the next cutover, and never twice: the run that takes a
  cycle leaves an artifact with its name.

A list it cannot read turns the job red, and the next Stage end asks again.

Replayed over GitHub's own record of the 20 cycles from December 30, 01:00 to
January 1, 10:00: 19 would have started, 8 to 52 minutes after the hour. The one
that would not is the 01:00 of December 30, whose Backup ran for two hours;
tournaments are closed at that hour and the certificate could not have run.

Guards: `tests/unit/clubCertificateDue.test.ts`,
`tests/unit/standaloneClubCertification.test.ts`.
