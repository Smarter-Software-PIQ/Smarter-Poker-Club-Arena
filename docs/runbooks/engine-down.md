# EngineDown

Runbook for `EngineDown` in `infra/monitoring/alert-rules.yml` (group
`engine-health`). Written 2026-09-26, when the rule's runbook link was replaced:
it had pointed at `https://monitor.smarter.poker/runbooks/engine-down`, a host
that has never served anything (404 from Vercel's wildcard).

## What it means

```
up{job="engine_game_server"} == 0   for: 1m   severity: critical
```

Prometheus on engine-01 could not scrape the engine's `/metrics` for over a
minute. `up` is written by Prometheus itself, not by the engine: the scrape job
`engine_game_server` in `infra/monitoring/prometheus.yml` targets
`host.docker.internal:8080` every 15s. A zero means the request failed or timed
out, so one of these is true:

- the `club-arena-engine` container is not running, is restarting, or is not
  listening on 8080;
- the process is alive but its event loop is so saturated that `/metrics` does
  not answer inside the scrape timeout;
- the host is down. Then Prometheus is down with it and this alert cannot be
  delivered at all; `MonitoringCanary` going silent is the signal for that case.

Player impact: no table can tick while the process is gone.

Both `EngineDown` and `EngineScrapeDown` exclude scrapes while the matching
engine reported a maintenance break in the last six minutes. They match
`job, instance` explicitly: additional producer labels do not defeat the guard,
and a break on another engine cannot hide this engine's outage. The lookback
survives a missing metric during cutover; an outage that outlasts it still pages.

## First checks

1. The clock: `date -u`. Inside :53-:01 with an engine release cutting over is
   expected; outside that window it is not.
2. The public health endpoint, from anywhere:
   `curl -s --max-time 10 https://engine.smarter.poker/health | head -c 400`.
   No answer at all means the process, or Caddy in front of it, is down. An
   answer with `"liveness":"ok"` while Prometheus says `up == 0` points at the
   scrape path (Docker networking, `host.docker.internal`), not at the engine.
3. On engine-01 (`5.161.252.33`; `178.156.160.206` is the TURN server, not the
   engine):
   - `docker ps --filter name=club-arena-engine`: running, and for how long;
   - `docker logs --since 10m club-arena-engine | tail -100`: the last thing it
     said;
   - `docker logs --since 30m sp-autoheal`: autoheal restarts the container
     when the Docker HEALTHCHECK (which reads `poker_engine_liveness`) fails;
   - `curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/metrics`: the
     same request Prometheus makes, from the host;
   - `dmesg -T | grep -i -E 'killed process|out of memory' | tail`: an OOM kill
     leaves nothing in the container log.
4. Prometheus itself, on the box:
   `curl -s localhost:9090/api/v1/targets | python3 -m json.tool | grep -A8 engine_game_server`.
   `lastError` for the scrape usually names the cause (connection refused,
   context deadline exceeded).

## Likely causes

| Signal                                                       | Cause                                                                                                                       |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Container restarting, autoheal log names it                  | Liveness went to 0; compare `poker_dead_stalled_tables` with `poker_dealable_tables`, then `docs/runbooks/tables-frozen.md` |
| Container exited, OOM in `dmesg`                             | Memory; `docs/runbooks/engine-memory.md`                                                                                    |
| Container up, `/metrics` times out, `/health` slow           | Event loop saturated; `docs/runbooks/tournament-scheduler-and-engine-saturation.md`                                         |
| `EngineRestartedOutsideTheBreak` fired too                   | An unannounced restart; that rule's description walks the autoheal, OOM and hand-run restart cases                          |
| Inside the break, an `auto-deploy-hetzner.yml` run is active | The scheduled cutover; confirm the new process answers `/health` with the expected `releaseSha` after :00                   |

## Every Host Dark At Once

Written 2026-12-18. From 04:50:42 to about 10:16 America/Chicago that day the
engine, the client static origin and the Backup host all stopped answering in
the same minute. The hosting provider had suspended the account's products for
an overdue invoice. An agent took about 35 minutes to work that out. Read this
section first whenever more than one host is dark.

### The signature

- `https://engine.smarter.poker/health` (5.161.252.33, Ashburn),
  `https://ca-static.smarter.poker/build-info.json` (5.161.121.210, Ashburn)
  and the Backup host (49.13.232.218, Nuremberg) all TIME OUT from GitHub
  Actions and from anywhere else. Not an HTTP error: no connection at all.
- `https://smarter.poker/hub/club-arena/` returns Vercel's 502
  `ROUTER_EXTERNAL_TARGET_CONNECTION_ERROR`: the World Hub is up and its
  rewrite cannot reach the origin. The rest of smarter.poker loads.
- The database is healthy and pg_cron keeps running. `StallWatchBlind` and
  `EngineUnreachable` fire from the database side; nothing arrives from
  Alertmanager, because Alertmanager and Prometheus run on engine-01.
- Two regions at once rules out a host, a rack, a deploy and a bad release.
  Three hosts that share nothing but the provider account means the account.

Since migration `20261218164513` the outside watch names this itself:
`ProviderHostsUnreachable` (source `provider-hosts-watch`) is recorded when the
engine read and the static origin read have both failed at connection level
for 180 seconds while a control read through dns.google answered, and the owner
is paged "Hosting Account Needs A Look". If that alert is firing, start at
"What ends it". If more than one host is dark and it is NOT firing, read
`last_result` in `smarter_private.ca_provider_hosts_watch_state` for the
`live` row: its `verdict` and `observed.reason` say what the watch could not
tell.

### The cause class

The provider account: an overdue invoice (2026-12-18; the card on file had
bounced on October 28 and again on November 28) or an abuse lock. The provider
blocks the servers' addresses. The servers themselves keep running.

### What an agent does, and does not do

- Do not SSH. `ssh ca-engine` and `ssh ca-backup` both time out, and a retry
  cannot help and can extend a fail2ban ban once the block lifts (CLAUDE.md
  1.2.5). One timeout is the answer; stop.
- Do not dispatch a deploy, a Stage run, a Backup refresh or a publish. Every
  one fails at the same connection and raises a false release alert.
- Do not restart, rebuild or roll back anything. Nothing on the hosts is
  broken.
- Confirm the signature with the three reads above and one read of the
  provider's public status page, then tell the owner in plain words that the
  hosting account needs a look. No agent tool can read the provider's
  invoices or pay one.

### What ends it

Only the owner can end it: sign in to the provider, open Invoices, pay
anything overdue, and check the account for an abuse or verification notice.
The provider lifts the block by itself; on 2026-12-18 that took about 11
minutes after payment (paid about 10:05, block lifted about 10:16 Chicago).

### What to verify after

Recovery is automatic and needs no repair job: the engine process restarts
itself and deals again (2026-12-18: process back 10:16:58, first hand
10:18:28).

1. `curl -s --max-time 10 https://engine.smarter.poker/health`: a `200` with
   `"liveness":"ok"`, a young `uptime` and the `releaseSha` that was serving
   before.
2. `https://ca-static.smarter.poker/build-info.json` and
   `https://smarter.poker/hub/club-arena/build-info.json` return the same
   revision as before the outage.
3. Tournaments whose start time passed while the hosts were dark: read each
   one's status and registration rows before touching it, and settle only
   what the engine's own start and refund paths left wrong, under CLAUDE.md
   10.9.
4. `ProviderHostsUnreachable`, `EngineUnreachable` and `StallWatchBlind` have
   each recorded their resolve, and the next scheduled cutover is prepared
   (`docs/ENGINE-RELEASE-RUNBOOK.md`).
5. The Backup host answers its own workflow's read again. It was dark for the
   same hours, so check its copy before the next certification relies on it.

### What this cannot do

The watch sees the hosts go dark. It cannot see an invoice coming due: that
warning is the provider's own email and a working card on file.

## What not to do

- Do not `docker restart` the engine outside the :55 break to clear the alert.
  A restart voids every hand in flight on every table and drops every socket;
  section 13 permits it only inside the announced break. If the process is
  already gone, bringing it back is recovery; if it is alive and slow,
  restarting it is a second outage.
- Do not add a watchdog, cron or repair job as the answer (CLAUDE.md 10.11,
  10.12). Find the cause (an OOM, a hot loop, a crash) and change that line.
- Do not edit alert rules on the box. A rule change is a pull request in
  `infra/monitoring/` (CLAUDE.md 10.84).

## Where the owning code lives

- Scrape job: `infra/monitoring/prometheus.yml` (`engine_game_server`).
- `/metrics` and `/health`: `server/src/GameServer.ts` (`getStatus` and the
  Prometheus text built beside it), served from `server/src/index.ts`.
- Liveness verdict: `server/src/engine/EngineLivenessVerdict.ts`, pinned by
  `server/src/engineLiveness.test.ts`.
- Autoheal: `infra/monitoring/autoheal-compose.yml`.
- The break-guarded twin of this rule: `EngineScrapeDown` in
  `infra/monitoring/engine-freeze-rules.yml`.
