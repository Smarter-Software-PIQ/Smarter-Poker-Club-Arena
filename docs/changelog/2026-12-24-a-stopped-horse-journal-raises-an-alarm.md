# A stopped Horse decision journal raises an alarm

From the 22:00Z engine release on December 24 all four Horse decision journal
writers refused every record (cause and fix:
`2026-12-24-the-journal-keeps-three-days-on-every-shard.md`). Nothing reported
it: the state was a field of `/health`, which nothing scrapes.

The engine now publishes `poker_horse_journal_writers_stopped`, and
`HorseBrainJournalStopped` (warning) fires when it averages half a writer or
more over 15 minutes. It averages because a stopped writer is restarted every
minute and reads `ready` for a few seconds each time.

**When it fires:** read `horseJournal.capture` in `/health` for the reason. No
decision, action or chip is affected. The hands it could not write are missing
from the journal; `ca_horse_decision_records` is written separately.
