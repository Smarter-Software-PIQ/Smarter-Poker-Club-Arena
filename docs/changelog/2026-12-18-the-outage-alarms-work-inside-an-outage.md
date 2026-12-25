# 2026-12-18: The outage alarms work inside an outage (incidents `e2e05fc7`, `e3a900aa`, `7a5ee5ab`)

A second look at this morning's Hetzner outage found two more defects. The first was made worse by this lane's own fix (#13682).

## 1. The road probe could be killed before it reported

`collect-monitoring-health.sh` is killed at 45 seconds. Its smarter.poker probe came after two database reads of up to 25 seconds each and asked its hosts one at a time. Measured with every destination black-holed, the result reached disk at about 70 seconds. #13682 had added two more calls of 5 seconds. The alarm did fire this morning, because the lookups failed faster than they timed out; nothing guaranteed that.

The probe now runs first, its three calls run together, and it does not need the engine's env file. The same measurement gives about 12 seconds.

## 2. One bad reading kept a critical alarm lit all day

`RecoveryStackDegraded` fired at 05:34 Chicago with 4 failures and was still firing twelve hours later on a healthy engine. The audit runs once a day, at 05:17, which was inside the outage. Some of its assertions read live state (engine health, engine version, scrape targets), and nothing read them again. The same shape cost two days on 2026-11-13.

A failed audit now runs again every ten minutes until it passes, through systemd's own `Restart=on-failure`. It is a read-only audit: this measures again, it repairs nothing. The unit is written by the engine installer, so this half is live from the first certified cutover that carries it.

## 3. What an independent review of #13682 then found

- **A flapping connection silenced the alarm.** The five minutes were counted on the combination of two readings. A connection that came back one minute in five moved the alarm between its two rules and restarted both counts, so nothing ever fired. The window now sits on each reading.
- **Broken name lookups on engine-01 were blamed on smarter.poker.** The first control is an address, so it still answered. A third reason, `monitoring_host_dns`, names that case.
- **Expiry checks could starve the money gauges.** Up to a dozen reads of 20 seconds ran one after another before the money snapshot, inside a 45 second limit. They now run together at 5 seconds each.
- **Nothing said when the probe itself stopped.** `RoadProbeMetricsStale` does (class row in `20261219001552`).
- **A full disk could read as a lost connection.** The probe's answers went through temporary files. They now go through pipes, and a control that could not be read is left out instead of being a 0.
- **The sandbox source for two collectors did not allow their output folder.** Fixed in `infra/security/hetzner-host-hardening/`, with a test that reads the folder from each script.

## Also

The read-only monitoring job prints the road probe and the recovery audit, so both can be read live without a deploy.

Pinned by `tests/the-road-alarm-reports-from-inside-a-blackout.law.test.ts` and `tests/the-recovery-audit-runs-after-the-daily-install.law.test.ts`.
