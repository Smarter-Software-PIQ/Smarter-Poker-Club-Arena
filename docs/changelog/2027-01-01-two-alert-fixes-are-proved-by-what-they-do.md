# Two alert fixes are proved by what they do, not by their words (2027-01-01)

#15404 (an orphan claim alert closes when its event ends) and #15473 (an owner alert is limited per game) were guarded against a later rewrite by a marker in the text. A rewrite that kept the marker and broke the behaviour passed every test.

- `tests/unit/anOrphanClaimAlertClosesWhenItsEventEnds.pg.test.ts` builds production's own resolver on PostgreSQL and runs the two statements that close tournament alarms on nine cases.
- `tests/unit/anOwnerAlertIsLimitedPerGame.pg.test.ts` stopped at the migration it was written for. Its tests now run on the route as later migrations leave it.
- `tests/helpers/laterBodies.ts` carries every later definition and edit of a function onto the one a proof has installed. An edit it cannot read fails the proof, with the file's name.

Shown to fail on five rewrites that keep the words, each of which passed every test before. No function changed.
