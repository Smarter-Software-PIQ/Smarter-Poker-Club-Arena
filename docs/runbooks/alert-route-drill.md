# The Weekly Drill Of The Owner Alert Route

`ca-alert-route-drill-weekly` runs `public.fn_ca_alert_route_drill()` every Tuesday at 10:23 AM Chicago (16:23 UTC; 11:23 AM in summer). It records synthetic frozen tournament, knockout backlog and blocked settlement alerts through the function the Alertmanager intake's writer calls for each alert, checks the bell and the Messenger message the owner route writes, and unwinds every row, so the owner receives nothing. Each run is one row in `smarter_private.ca_alert_route_drills`.

A failed check records `AlertRouteDrillFailed` (source `alert-route-drill`, critical) in the operational inbox for the agents; it maps to no owner page kind. Read the run's `results`: each arm says what the route did. The next passing run resolves the alert.

What the drill proves: the alert names map to their kinds, the page state counts a page, every senior platform recipient gets the bell, the Messenger message is written from the system sender into the owner's conversation, a repeat is held, a warning and another club's tournament write nothing. Since 20261231203636 it also proves that a tournament paged three times that day is held while another pages at once, that a storm of frozen tournaments ends in one summary that later ones are added to, and that every alert naming a game writes nothing for a finished or cancelled one. Its first arm proves only that Alertmanager delivered some alert to the inbox in the last 24 hours.

What it cannot prove: that Prometheus on the monitoring host has the `tournament-frozen` rules loaded and that they fire on real series (the fixtures in `tests/monitoring/tournament-frozen.test.yml` prove the expressions), and anything after commit (the push to a phone, the Messenger pop-up).

The alerts themselves, and what to do when one fires, are in `docs/runbooks/tournament-frozen.md`.

## When The Route Itself Is Broken

`OwnerAlertRouteBroken` (source `alert-route-drill`, critical) means `fn_ca_a_real_alert_reaches_the_owner` failed and the owner is getting plain pages: no game, no reason, no limit per game. `payload.error` has the database error and `payload.inbox_id` the alert it failed on. Fix the function or the table it names, then run `SELECT public.fn_ca_alert_route_drill();`. A run that passes every check resolves the alert.

## How A Page Leaves The Write That Raised It

An alert is an ordinary row, and money and game writes raise alerts inside their own transactions. The alert's trigger only adds one row to `smarter_private.ca_owner_page_outbox`, which shares no lock with any other alert. The ten second job `ca-bulk-read-gives-way-10s` calls `smarter_private.ca_ten_second_round()`. After the read guard it always ran, that calls `smarter_private.ca_owner_pages_drain()`, which runs the owner page route for one row at a time, each in its own transaction. A page arrives at most about ten seconds after the commit. A page that fails on a lock is tried again.

An alert that arrives from outside (Alertmanager, and the Hetzner watch that GitHub runs) does not need that job: the trigger `an_alert_from_outside_needs_no_job` sends its page as the last step of its own transaction. So `EngineDown` still reaches the owner when `pg_cron` has stopped. If that page meets a lock for half a second it is left to the job. Alerts raised inside the database still need the job.

`OwnerPagesNotSent` (source `alert-route-drill`, critical) means pages have waited five minutes, failed six times, or the ten second job no longer sends them. Read `SELECT smarter_private.ca_owner_pages_waiting_reason();` and `last_error` on the waiting rows. The hourly guard watch sends what is overdue and closes the alert.

A finding whose incident is locked by another open transaction waits 50 ms and then goes to `smarter_private.ca_incident_raise_queue`; the same job files it. The same holds for its page (one row per finding in `ca_incident_notify_ledger`), for a critical financial alert whose cause group is locked, and for the promo sweep's alert. A write that resolves an alert has the same limit and queue: when its incident is locked, the resolved alerts are queued and the incident closes within about ten seconds. So has the alert of a held tournament day. A queued finding about an alert that was resolved in the meantime is not filed. One that cannot be filed is in `ca_incident_file_failures` with source `ca_incident_raise_file`. No function that runs when an alert is raised may wait longer than that for a lock.

## A Money Finding Is Read Twice

Every money finding takes one door to the owner, `public.fn_ca_incident_notify`, and that asks `smarter_private.ca_money_page_gate`. One row per finding in `smarter_private.ca_money_second_readings` says what was decided, when and why.

- Its own check is read again after 30 seconds (the hourly conservation sweep, the rake law) or 45 seconds (the Diamond report), by the ten second job, after it has sent its pages (`smarter_private.ca_money_findings_round`). Still there: he is messaged. Gone: he is not, and the incident stays open for the agents.
- Nothing missing, or nobody but test accounts: he is not messaged. The incident stays open, and the finding is read again each time its check finds it again.
- 1,000 chips or Diamonds and more, or a finding that grew while it waited: he is messaged at once. The number is in `smarter_private.ca_money_page_terms` and nowhere else.
- A check that nothing can read again, or a reading that fails: he is messaged, and the message says the check was read once.
- A reading that hangs is ended by the two minutes the ten second job has, and the next round sends the finding unread. Until then pages raised inside the database wait, and pages from Alertmanager do not.

A check added to `fn_ca_conservation_sweep`, or an area added to `fn_ca_diamond_health`, is read twice without any change. Any other new source is sent at once until `smarter_private.ca_money_second_look_after` gives it a wait and `smarter_private.ca_money_finding_read` can read it. The reader must only read. A check with a window must be read for the window the finding was found in: a loss that slips out of it while the finding waits is not repaired. The drill's `a_money_alert_proves_itself` arm sends one finding of each kind.

The promo audit files its finding here too, as `promo_job:untracked_leak`. So does the Monday close check, as `weekly-close:<part>`: `close` means the week's union run is not complete by 10 AM Central, `not_running` that the check itself has not run for two hours. Every function that can message an owner is named in `docs/attestation/owner-message-writers.json`; those marked `money_past_the_door` still do so without a second reading.

The three Alertmanager money alerts do not pass this door: their rules already hold for 2, 10 and 15 minutes before they fire.

## A New Alert Is Tried In Silence

An alert name reaches the owner only after 24 hours recorded for the agents alone with no false alarm. `smarter_private.ca_owner_alert_trials` holds one row per name; `graduated_at` is empty while a name is on trial. The names mapped on 2026-12-31 were grandfathered.

1. Map the name in a full `CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind` and add its row to `tests/fixtures/owner-alert-matrix.json` with a test for every state.
2. Its first alert starts the trial. The alert row carries `payload.owner_trial`, which says the owner was not messaged.
3. Within the hour of being mapped the name raises `OwnerAlertOnTrial` (source `alert-route-drill`) in the operational inbox, from `smarter_private.ca_owner_alert_trial_watch()` inside the hourly `fn_ca_guard_defs_watch`. It stays open until the trial is over: until then a real fault under this name is for the agents to act on, because the owner is not told.
4. Judge each alert: `SELECT smarter_private.ca_owner_alert_trial_verdict('<source>', '<alert name>', <true if it was wrong>, '<evidence>', '<who>');` A wrong one starts the 24 hours again. An alert about a game that is over, or still waiting for its players, is counted as wrong by itself.
5. The first alert after a clean 24 hours, with none waiting for a verdict, graduates the name and reaches him. Never set `graduated_at` by hand.

The drill's `new_alert_trials_are_moving` check fails when a trial is three days old without a clean day, a verdict has been owed for a day, or a mapped name has no trial record. Judge the alerts, or fix the alert, and the next run passes.
