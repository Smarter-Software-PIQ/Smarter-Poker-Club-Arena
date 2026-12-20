# A Hetzner Suspension Is Paged In Two Minutes (2026-12-18)

## What Happened

Hetzner suspended the account for an overdue invoice (the payment was returned
by the bank). All seven servers kept running, but Hetzner blocked their public
IPv4 and IPv6 (`hcloud`: `public_net.ipv4.blocked = true`). engine.smarter.poker,
the Backup standby and ca-static were unreachable from 04:50:53 to about 10:18
Chicago, five and a half hours, before anyone identified the cause.

## Why Nobody Was Told, And Why Nobody Knew The Cause

1. The outside health watch (`fn_ca_engine_crash_watch_step`, every 15 seconds
   from the database) saw the first failed probe at 04:50:53, but it treats the
   whole 4 to 6 AM Chicago window as quiet, so it declared nothing until 06:00
   (crash event 118, after 277 failed probes).
2. What it declared, `EngineUnreachable`, had no owner page kind, and since
   2026-12-10 (the owner hears only money) its Messenger escalation is recorded
   and never sent (reliability notification 1183, `suppressed_observe`).
   Alertmanager's `EngineDown` runs on engine-01, which was itself blocked.
3. Nothing read the one flag that names the cause. Hetzner publishes it on
   every server, and the project's hcloud token was on the ops Mac all along.

## What Changed

- **The ops Mac reads the flag.** launchd service
  `com.smarter-poker.hetzner-network-watch` runs
  `operations/ops-mac/hetzner_network_watch.py` every minute: `hcloud --context
smarter-poker server list -o json`, one reading per run, handed to
  `public.fn_ca_hetzner_network_report`. It runs on the Mac because a Hetzner
  host whose IP is blocked cannot report it. A list it cannot read (hcloud
  missing, a timeout, an API refusal, no servers) is reported `ok=false` with
  the error and never resolves anything.
- **A blocked IP pages the owner within a minute.** The first reading with a
  blocked public IPv4 or IPv6 raises one critical `HetznerPublicIpBlocked` per
  episode (source `hetzner-network-watch`): "Hetzner has blocked the public IP
  of <servers>: account suspension (usually an unpaid or returned invoice). Do
  not reboot or re-IP; pay the open invoice at accounts.hetzner.com." It pages
  through the owner page route (new kind `hetzner_blocked`, title "Hetzner
  Blocked Our Servers") and resolves on the first readable list with nothing
  blocked.
- **An unreachable engine pages at 2 minutes, with its cause.**
  `public.fn_ca_hetzner_network_watch()` (pg_cron
  `ca-hetzner-network-watch-1m`) reads the crash watch's outside probe and
  raises critical `EngineUnreachableFromOutside` (kind `engine_unreachable`,
  "Engine Unreachable From Outside") once it has failed for 2 minutes. Inside a
  quiet window it waits 15 minutes, unless Hetzner reports a blocked server,
  which pages at 2 minutes whatever the clock says. The summary says whether
  Hetzner reports a block (with the instruction), no block ("so this is not an
  account suspension"), or is unknown. Resolved when the probe answers again.
- **A dead watch is never an all-clear.** `HetznerNetworkWatchSilent`
  (warning, no owner page) when no readable list has arrived for 5 minutes.
  The Mac itself is also watched by `smarter_private.host_heartbeat_check`.
- Classes (data-only `20261218173836`): `HetznerPublicIpBlocked` and
  `EngineUnreachableFromOutside` are `engine_crash` beside the crash watch's
  own `EngineUnreachable`; `HetznerNetworkWatchSilent` is `monitoring_self`.

Owner decision 2026-12-10 ("NARROW", Messenger hears only money) is
untouched: no Messenger message is added, only the governed owner page route
the domain and certificate renewals use.

## Proof

- `scripts/ci/test-a-hetzner-suspension-is-paged.py` (workflow
  `a-hetzner-suspension-is-paged.yml`): the exact migration on PostgreSQL 17
  with the production owner page route, and the real watcher through a
  stand-in hcloud, replaying the incident minute by minute (RED before: no
  page kind, no reader) and every other outcome.
- The migration's own probe replays the incident inside the install
  transaction, including the owner page, and unwinds.
- `tests/a-hetzner-suspension-is-paged.law.test.ts`.

## Not Changed

The crash watch itself (its quiet window still governs its own
`EngineUnreachable`), any player, chip, seat or ledger row.
