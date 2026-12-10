# tests/a-stalled-background-read-is-one-outage.law.test.ts

A background read that stalls on the player's own network (request deadline, browser timeout, code-less transport failure) is filed once per outage per surface, never while the page is hidden or offline, backs off (base, 2x, 4x to a cap) until a read succeeds or the tab or `online` wakes it, and a server refusal is still filed every time; the tournament ticker, satellite card destination and tournament details page route their background failures through src/lib/backgroundReadOutage.ts.
