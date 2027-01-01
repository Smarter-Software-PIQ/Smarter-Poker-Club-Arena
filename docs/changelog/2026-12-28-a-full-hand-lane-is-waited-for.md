# A full hand lane is waited for, not left

**Seen.** December 27, 8 to 10 PM Chicago: no freeze, but 1.66% of tournament hands started late. They came in bursts
after the big starts (Prime Time Free Buy 8:30, 386 entrants; 100 Chip Mystery Bounty 9:00).

**Cause, from the engine's own readings.** Every tournament hand saves its steps over eight direct database connections.
One call works 6 ms in the database and holds its connection for the 75 ms round trip. At 8:35 PM the lane carried 31
calls a second, was full for a moment again and again, and turned away 4.4 a second: a call that found all eight busy left
at once, although it had a 50 ms allowance to wait. The turned-away calls took the shared road, whose limiter for one
tournament had them queue about 250 ms each (44 seconds of waiting in seven minutes, against half a second before 8:30).
Refusals and late hands rise and fall together through the evening.

**Change.** Ten connections instead of eight, and a call that finds them busy waits its 50 ms in line (at most ten do).
With one coming free about every 13 ms nearly all are served. Connections open side by side at start, so ten still fit the
five seconds. `poker_f06_lane_waited_total` counts them beside `..._admission_refused_total`.

**Memory.** Two more connections, 22 of the 24 the login may open. With 20, the server never had less than 6.7 GB free in
that rush. Each still ends itself within ten minutes.

**Not changed.** What a call does, its fallback, and "never sent twice".
