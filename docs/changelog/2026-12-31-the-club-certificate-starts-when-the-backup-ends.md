# The club certificate starts when the engine's backup ends

The standalone club certificate listened for the moment a sealed engine update
asked for its backup. On its first real update (2026-12-31 22:05Z) GitHub
started the workflow and its condition skipped it. The finished backup run meets
every part of that condition; a run's title is the part that is not settled when
the run is only requested. The daily trigger, which waits for a run to end,
worked the same evening.

It now waits for the backup to end, about six minutes later, for both triggers.
A test refuses the earlier event.
