# horse-exposure-row-per-run (2026-12-23)

Rows: `operational_alert_events` 462195 (the episode) and its 30 repeats, 462209 to 463047, source `horse-exposure-watch`.

- Production body read 2026-12-23: md5 `9c99b7622c726fd4b88803b368f83c92`. The native proof rebuilds it from the
  repository's own migrations and gets the same md5.
- First row 456340 (2026-12-14) is resolved under the plain key. Each later row carries the plain key plus the minute of
  its run in Central time (`...:202612211646`, `...:202612211746`, ...).
- Native proof, PostgreSQL 16 locally (CI uses 17): 20 of 20 checks pass. Before the migration, one repeat run in the
  second episode takes the rows from 2 to 3. After it, three runs leave them at 3.

The rows are not a fault in play. The person really is ahead of the Horses at that game, and the Horse lane owns that
question. After install the open rows keep firing until the episode ends, then all resolve together.
