# The Weekly Drill Of The Owner Alert Route

`ca-alert-route-drill-weekly` runs `public.fn_ca_alert_route_drill()` every Tuesday at 10:23 AM Chicago (16:23 UTC; 11:23 AM in summer). It records synthetic frozen tournament, knockout backlog and blocked settlement alerts through the function the Alertmanager intake's writer calls for each alert, checks the bell and the Messenger message the owner route writes, and unwinds every row, so the owner receives nothing. Each run is one row in `smarter_private.ca_alert_route_drills`.

A failed check records `AlertRouteDrillFailed` (source `alert-route-drill`, critical) in the operational inbox for the agents; it maps to no owner page kind. Read the run's `results`: each arm says what the route did. The next passing run resolves the alert.

What the drill proves: the alert names map to their kinds, the page state counts a page, every senior platform recipient gets the bell, the Messenger message is written from the system sender into the owner's conversation, a repeat is held, a warning and another club's tournament write nothing. Its first arm proves only that Alertmanager delivered some alert to the inbox in the last 24 hours.

What it cannot prove: that Prometheus on the monitoring host has the `tournament-frozen` rules loaded and that they fire on real series (the fixtures in `tests/monitoring/tournament-frozen.test.yml` prove the expressions), and anything after commit (the push to a phone, the Messenger pop-up).

The alerts themselves, and what to do when one fires, are in `docs/runbooks/tournament-frozen.md`.
