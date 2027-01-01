# A sealed engine release is logged as sealed

The engine cutover log (issue #11599) said `REFUSED (the serving engine keeps running)` three times about an engine that
had sealed and was serving: `d1fd54b4` (December 29), `5c6dd714` (December 31) and `b621f3a4` (January 1).

**Cause.** The log step wrote SEALED only when the release was sealed and the check after the swap passed. Everything
else was written as a refusal.

**Effect.** The next entry counted its changes from the release before, so its list was wrong. The late-hands reading
looks for a seal in the log, so it skipped the releases whose check had failed. People reading the log were told the old
engine was still running.

**Fix.** A sealed release is logged as SEALED with its SHA, and a `Check after the swap: FAILED` line names the stage.
When the host has accepted a rollback the entry says `ROLLBACK REQUESTED` and names no seal. Nothing that decides,
checks or rolls back a release changed.
