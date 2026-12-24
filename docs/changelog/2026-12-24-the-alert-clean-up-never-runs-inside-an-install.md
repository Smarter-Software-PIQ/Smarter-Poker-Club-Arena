# The alert clean-up never runs inside an install

`20261224043100` was refused twice at 13:15 UTC on December 24. Each time it was cancelled at the 8 second statement
limit, inside the pass that closes old alert copies. The installer never skips a refused older file, so four newer
migrations waited behind it. One was the Terms revision players need: nobody could accept the Club Arena terms.

- **Cause.** The pass compared `id::text` with a piece of each alert's key. No index serves that, so it read every
  financial alert and every incident for each row. A later step reads 6.5 seconds of alert history on its own, and the
  install ran the whole pass up to ten times.
- **Fix.** The two joins look the incident up by its primary key: 8 ms and 1 ms on production, read only. The install no
  longer runs the pass. `fn_ca_prune_operational_telemetry` already runs it every hour outside prime time.
- **Unchanged.** Which alerts it closes, and that it never marks a cause as verified.

The file had never installed, so it is corrected in place. The native proof in `scripts/ci/test-hand-gap-watch.py`
checks eleven rows, closed and not closed, and that the install closes none.
