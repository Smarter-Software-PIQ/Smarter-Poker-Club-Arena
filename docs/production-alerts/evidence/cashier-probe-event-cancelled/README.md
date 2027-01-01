# cashier-probe-event-cancelled

Rows 466665, 466666, 466667. Read on production at 2026-12-31T19:07Z, read only.

- Probe runs: 16:42Z passed 75 steps. 17:42Z and 18:42Z were refused at `sandbox_guard`: "the probe tournament is cancelled".
- The event `2f1412c8-f81e-4d23-b9db-decb9af7e914` (room 3712) has `ended_at` and `updated_at` 2026-12-31 17:27:02.549877Z. Two events in room 1996 ended at 17:27:02.494686Z, in the same install.
- Migration 20261231160235 merged at 17:20:10Z (#15466). Its closing loop takes every venue that is retired, inactive or suppressed.
- Sandbox rooms 3711 and 3712: `is_active` false, `is_suppressed` true, `retired_at` null. The only event ended in them today was the probe's. Room 3711's games were closed before today.
- The installed function's md5, `6221eadfdd192ab87bf8ea837f6dc997`, equals the md5 of the merged file's function on a scratch database.
- The event's 312 entries are all cancelled, the last at 16:42:20Z.
- Not found anywhere: the event's status before 17:27Z.
