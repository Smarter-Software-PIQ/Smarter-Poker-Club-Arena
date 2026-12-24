# The seat capture waits for the engine's countdown (2026-12-23)

`fn_platform_frozen()` turns true two minutes after a break is announced, by the clock. The engine writes
`counting_down` a moment later. `capture_frozen_seats` polls once a second, and a poll that landed between the two
refused the build with `frozen_seat_capture_failed` (`active_freeze_row_unavailable`).

Runs 50989327320, 51059097911 and 51146029378 on 2026-12-22 were each refused on a row read 120.01 to 120.02 seconds
after its announcement: frozen, phase `last_hand`, no start time.

The first capture now keeps polling while the trial's own break ("Deployment Recovery") is in exactly that state. The
deadline is unchanged, and an engine that never starts its countdown is refused as `freeze_never_started_counting_down`.
Only a `counting_down` row becomes the boundary. The engine's routine break and every later check are refused as before.

Not run on the Backup host. Tests: `tests/a-rehearsal-never-meets-the-engines-own-routine-break.law.test.ts`.
