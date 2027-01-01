# server/src/engine/aHandThatCannotBeSavedWaitsAtItsOwnTable.law.test.ts

A tournament hand the database does not answer is saved again by the engine that
owns it, with the same bytes, and only its own table waits. It lets go for a
hand-off of the event, a maintenance break, a lost lease or after ten minutes.
Until 2027-01-01 the engine gave up after 34 seconds and the whole event was
handed on.
