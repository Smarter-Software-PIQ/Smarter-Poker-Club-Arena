# The heartbeat session says when it is off (2026-12-26)

Lease renewals have their own database session so they never queue behind game
traffic. It was off through two incidents (2026-09-22 and 2026-09-26) and
nothing said so. It is on today: the metric reads 1 and all 1,440 heartbeats of
the last measured hour used it.

`LeaseHeartbeatSessionNotConfigured` warns when it has been off for 30 minutes.
It is filed as `table_liveness` with the other lease alerts. Carried from #5373.
