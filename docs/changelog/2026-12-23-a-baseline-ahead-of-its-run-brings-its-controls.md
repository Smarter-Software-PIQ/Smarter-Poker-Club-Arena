# A baseline ahead of its run brings its controls

On the night of December 23, 2026 Backup run 51264981249 (commit `09f6d667`) claimed the freeze baseline `310d0fb5`, which had merged two minutes after it. It kept its own older commit as release controls. The certify step refuses a build its controls do not contain, so the run ended 48 minutes later with no verdict, and the baseline's own run had already stood aside for the claim.

The post-seal path checks that the baseline is at or behind the run's commit. The push and schedule path did not. Now, when the baseline is ahead, the controls move to the baseline, which `select-daily-engine.py` already admits for push and schedule runs. If the baseline may change `backup-engine.yml`, it is left unclaimed for its own run. An unreadable comparison behaves as before.
