# 2026-12-25: An engine outage needs two places that cannot reach it (alert 463683)

## What happened

At 11:04 AM Chicago on December 24 the outside engine watch failed three reads and paged `EngineUnreachable`. The engine was healthy: same process, leases 4 seconds old, hands finishing. Only the path from the database host to engine-01 had failed.

## Why

The watch had one vantage, and one prober cannot tell its own path from an outage. Of the 23 outages it had declared outside a break, 22 ended with the same engine process still serving. The December 9 rule recognises only TLS resets that come back too fast; these were 5 second timeouts.

## What changed

- The ops Mac reads the engine's public health endpoint every 15 seconds (`operations/ops-mac/engine_second_probe.py`, launchd, no new host or cost) and hands each reading to `public.fn_ca_engine_second_probe_report`.
- Migration `20261225162512`: on the tick that would page, the watch asks whether the Mac reached the same engine process since the failures began, within 45 seconds, and whether leases are fresh and a hand finished within 90 seconds. All true: one warning, `EngineProbePathFailed`, names the path. Anything else: `EngineUnreachable` pages on that same tick, about 30 seconds in, as before.
- The two-minute owner page (`EngineUnreachableFromOutside`) reads the same verdict. A server Hetzner reports as blocked still pages.
- The Mac's path failing alone, and the Mac going silent, are warnings of their own.

## What stops it coming back

`tests/an-engine-outage-needs-two-places.pg.law.test.ts` replays December 24 and six kinds of real outage through the exact migration on PostgreSQL, and refuses a later migration that drops the second place. The install itself repeats the main cases on the drill key and unwinds them.

## What it does not do

While the Mac is off, one failed path pages again. That is on purpose.
