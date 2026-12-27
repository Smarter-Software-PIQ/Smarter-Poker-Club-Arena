# A hand start whose answer was lost no longer stops a table for good

The practice stall loses every third database answer for twelve seconds. With the measure corrected to 220 seconds it
still found about one table in seventy that finished no hand afterwards, on every build it played, old and new. Those
tables were not idle: each dealt a new hand every few seconds, and none was ever saved.

**Why.** A tournament hand starts in one database call: permit, sequence 0, sequence 1. When the answer is lost the
engine sends the same call again. The first copy had left sequence 1 in the row, so the second copy's sequence 0 was
refused (`HAND_CONTINUATION_SEQUENCE_CHANGED`, 55000). The engine read 55000 as "nothing was saved", let the hand go
and dealt another. The first hand was still open, so the database refused every later one (`hand_permit_unresolved`),
and that refusal was retried without a limit. The counter meant to stop a table after three refusals was also cleared
before every fused save, so it never reached three.

**What changed.**

- Migration 20261227013457: the call recognises its own exact repeat and answers with the first one's receipt.
- The engine no longer reads "the hand is already there" as "no hand was saved"; that table goes to its successor.
- The refusal counter is cleared by a save, not before it, and a table refused six times in a row behind a hand that
  never closes goes to its successor too. The recovery event names the reason.
- `scripts/ci/test-a-lost-hand-start-is-recognised.py` plays the fault and the fix on production's own functions.
- The practice stall prints a stopped table's recovery events.

Production's `engine_recovery_events` shows no table in this state from December 18 to 26: its hand starts travel on the
engine's own database lane, which lost no answer in that time.
