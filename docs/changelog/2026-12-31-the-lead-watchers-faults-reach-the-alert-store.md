# The lead watcher's faults reach the alert store

**What was wrong.** The Facebook lead watcher runs on the Mac with a separate watchdog. When the watcher was damaged, crashing or hung, `tell()` in `scripts/ops/lead-watcher/watchdog.py` told the owner by Mac notice, text, iMessage or email and recorded nothing. No lane could see that new leads had stopped alerting.

**Why.** It was built as a standalone program with no route to `operational_alert_events`.

**What changed.** The Mac's existing heartbeat runs `operations/ops-mac/lead_watcher_watch.py`. It reads the watcher's own files and keeps one open row while any of these is true:

- the program is missing or does not compile;
- no check has completed for 15 minutes;
- the watcher has decided Meta is refusing it;
- the watchdog reported a fault or a rollback in the last 7 hours.

The first heartbeat that finds none of them closes the row. A file that cannot be read opens and closes nothing. The heartbeat already has database access, so there is no new key or database function, and the installed watcher does not change. The row does not page the owner. A one-row migration gives the source its own reliability class, `product_health`; the alert already has that class by its name, so the two can go live in either order.

**Not changed.** The watcher and its watchdog still tell the owner directly. Whether they should is the owner's decision.

**Not covered.** "Text alerts are not delivering" and the daily notices about welcome emails, sign-up links and the marketing list are still told only to the owner.

**Live only after an install.** Merging does not update the Mac. Copy `lead_watcher_watch.py` and `credential_watch.py` into `~/.smarter-poker/ops`, then `heartbeat.sh`.

**Pinned by** `operations/ops-mac/test_lead_watcher_watch.py`, in Incident class proofs. It runs the real watcher and watchdog, so a changed log line or a new watchdog title fails CI.
