# tests/the-css-beat-runs-on-main-daily.law.test.ts

The daily "is main actually green" run (35 6 \* \* \*) runs CSS Beat, the Diamond playfield and the required CSS Beat gate against main itself, selecting every case because the run has no diff, and the WebKit reload probe qualifies main's worker when there is no base to compare. Until 2026-12-17 main never ran them, so a WebKit case timing out on main surfaced only as red shards on unrelated pull requests.
