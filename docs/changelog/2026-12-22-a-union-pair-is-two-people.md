# A union pair is two people (alert 376845)

- **Ruling:** Dan, 2026-12-22: "there can never be collusion if its against a horse". `20261222195500` applied it to every detector except the hourly union check, which still named Thediamond and the Horse acejessup.
- **Why it was left out:** a change to the check must run the whole check before COMMIT, and that did not fit the installer's limit.
- **Why the check was slow:** it looked up 8,077 people's seats. They hold 1,678 of 3.4 million rows, but the planner expected the average of 2,600 each and read the whole table every hour.
- **Fix:** `20261223021229` reads each person's own seats and leaves out a pair that includes a Horse. A warning whose every pair includes a Horse can now close on the check's own re-measurement.
- **Measured on production, rolled back, 2026-12-23:** 5.3 s before and 2.1 s after with warm storage. One cold run before the change took 31.7 s. A run of the new text took 26.4 s before that table was in memory; which part was slow was not recorded, so an install can still be refused by its own 9 second limit. A refusal changes nothing and can be sent again.
- **Unchanged:** the 8 table threshold, the winning-agent and chip-transfer signals, the order and the limit.
- **Proof:** `scripts/ci/test-a-union-pair-is-two-people-postgres.py`.
