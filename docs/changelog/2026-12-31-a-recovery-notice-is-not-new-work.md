# A recovery notice is not new work

When a monitor recovers, it records a row naming the alert it ends. Those rows arrived in the alert store as `new`, so the alerts lane opened and closed each one by hand: 46 of 71 in the last week of December.

A resolved row that names an earlier alert from the same source is now stored as `informational` on arrival, with that alert's id. The alert itself is unchanged. A recovery that matches nothing still arrives as `new`.

Migration `20261231171745`.
