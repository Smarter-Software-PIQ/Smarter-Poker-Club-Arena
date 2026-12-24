# A refused prepared hand is released

Alert 463456, `TableStoppedDealing`.

## What happened

Table `fc378950` of the 40 Chip Bounty Freezeout dealt nothing for 11 minutes 43 seconds on December 24.

| Time (UTC)   | Event                                                                     |
| ------------ | ------------------------------------------------------------------------- |
| 03:22:05.843 | Hand 63280600 finished and its post-commit work completed                 |
| 03:22:09.421 | The tournament asked to park the table for a break                        |
| 03:22:09.452 | A begin-and-save call left the engine, 31 ms later; no permit was written |
| 03:32:13     | The ten-minute pause reaper rebuilt the table (`permit=attempted`)        |
| 03:33:47     | The next hand was dealt                                                   |

## Cause

The database refuses to begin a hand on a table that is breaking. Since December 22 the engine is meant to
release a refused hand and go round again. It never could:

- `retainOriginalBatch` marks the save unconfirmed before it sends it.
- Only a confirmed save, or the release itself, cleared the mark.
- The release runs only when no write is in flight, and the mark counts as one.

The table kept a hand it could neither start nor drop, so it was never between hands and the break could
never claim it. The existing test replaced `retainOriginalBatch`, the one method that sets the mark.

## Change

- A refusal clears the mark: the database answered, and its statement rolled back.
- If another write is still out and the refused hand cannot be released, the table is rebuilt at once
  instead of ten minutes later.
- A save nobody answered is unchanged. It is still unconfirmed and still rebuilds the table.

This changes the engine, so it reaches players at an engine cutover.

Evidence: `docs/production-alerts/evidence/refused-prepared-hand-held/README.md`.
