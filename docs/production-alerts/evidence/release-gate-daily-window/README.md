# 266082 to 268889: the release gate alarm fired every day at 12:11 UTC

**Rows.** 266082, 266228, 266380, 266851, 266894, 268338, 268889
(`EngineReleaseGateNeverOpens`, 2026-10-21 to 2026-10-23).

**Cause.** The rule looked back 3 hours. The engine had moved to one restart a day on
2026-10-20, so the alarm fired three hours after each healthy 04:00 Chicago break.

**Fix, already live.** #7785 (merged 2026-10-23, `6405d14ee`) made the window 26 hours. No row has
arrived since 2026-11-02. Deploy Monitoring run 51658850144 (2026-12-24 20:09 UTC) compared
the rules running on the engine host with the repository and found them the same.

**What was missing.** #7785 had no test. `tests/monitoring/release-gate-daily-window.test.yml`
runs the real rule through promtool. Run on 2026-12-24 with promtool 3.16.0:

| Window            | Result                                                 |
| ----------------- | ------------------------------------------------------ |
| 26h (current)     | passes                                                 |
| 3h (before #7785) | fails: it fires at 3h15m, with the gate opened on time |

It runs in `scripts/ci/test-fleet-throughput.sh`, which CI runs on any pull request that
touches `infra/monitoring/` or `tests/monitoring/`.
