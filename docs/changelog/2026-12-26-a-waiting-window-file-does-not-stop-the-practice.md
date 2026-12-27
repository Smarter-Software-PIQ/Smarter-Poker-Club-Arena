# A change that waits for 4 AM does not stop the practice tournament

From the afternoon of December 26 no build was played before its swap. The practice tournament is skipped while the
Backup's copy lacks a migration the candidate adds, and main carried two files that wait for the 4 AM window
(20261225163300 and 20261226170802). Production lacks them too until then, and the build is deployed without them, so
there was nothing to wait for. Each such file switched the check off for up to a day.

The question is now asked by `scripts/release/tournament-load/missing-migrations.sh`, which leaves out files that wait
for the window or say they were superseded, the rule the Backup's own certification already follows. A missing ordinary
migration still holds the build back.
