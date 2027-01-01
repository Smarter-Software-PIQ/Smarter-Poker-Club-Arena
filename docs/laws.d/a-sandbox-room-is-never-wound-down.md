# tests/a-sandbox-room-is-never-wound-down.law.test.ts

`smarter_private.wind_down_retired_commander_venue` leaves a Commander sandbox room alone unless it has `retired_at`. Sandbox rooms are inactive and suppressed by design, and the hourly cashier probe works inside one; winding it down stops the check that the cage can register, pay and refund.
