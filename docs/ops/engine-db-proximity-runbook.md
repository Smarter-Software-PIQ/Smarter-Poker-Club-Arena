# Engine and Database Proximity: Move the Engine to Hetzner Hillsboro

**Decision (2026-12-17, lane "engine and database sit close together"): move the
live engine host from Hetzner Ashburn (`ash-dc1`) to Hetzner Hillsboro (`hil`,
Oregon), next to the production database in AWS `us-west-2`. Keep the database
where it is. Keep the Backup host in Nuremberg.** Status: prepared, not executed.
Execution is a release-custody operation (AGENTS.md, `docs/ENGINE-RELEASE-RUNBOOK.md`)
done by the custodian in one 04:00-04:05 America/Chicago window.

Pre-check script: `scripts/ops/engine-db-proximity-precheck.mjs` (arithmetic in
`scripts/ops/engine-db-proximity-lib.mjs`, tested by
`tests/operations/engine-db-proximity.test.ts`).

## 1. Where Each Side Is (Measured 2026-12-17, Chicago Morning)

| Piece                                                                                           | Where                                                                                                                                                                                               | How it was read                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production database `PokerIQ-Production` (`kuklfnapbkmacvwxktbh`, Postgres 17.6, 2XL, 2,005 GB) | AWS `us-west-2` (Boardman, Oregon)                                                                                                                                                                  | Supabase `get_project`; pooler ELBs `pool-tcp-us-west-2-*.elb.us-west-2.amazonaws.com`                                                                                                         |
| Live engine `club-arena-engine` (server `180334729`, `ccx33`, `5.161.252.33`)                   | Hetzner `us-east` / `ash-dc1` (Ashburn, Virginia)                                                                                                                                                   | Hetzner metadata on `ssh ca-engine`; `hcloud server list`                                                                                                                                      |
| Backup host `club-arena-engine-standby-cx53` (server `180302815`, `cx53`, `49.13.232.218`)      | Hetzner `eu-central` / `nbg1-dc3` (Nuremberg)                                                                                                                                                       | Hetzner metadata on `ssh ca-backup`                                                                                                                                                            |
| Client origin `ca-static-origin-cpx11`, TURN `club-arena-turn`                                  | Hetzner `ash`                                                                                                                                                                                       | `hcloud server list` (not moved by this plan)                                                                                                                                                  |
| Engine to database path                                                                         | Engine REST calls enter Cloudflare at `IAD`, then travel to `us-west-2`; session-mode Postgres goes straight to the pooler ELB                                                                      | `/cdn-cgi/trace` from the engine (`colo=IAD`); `server/src/services/supabase/enginePgSession.ts`                                                                                               |
| Players                                                                                         | Overwhelmingly Chicago and the Midwest: residential and mobile networks enter Cloudflare at `ORD` (Illinois, Wisconsin, Michigan, Indiana), `OMA` (Iowa), `STL`, `MCI`, `MSP`, a few at `IAD`/`ATL` | Supabase edge logs, 24 h, grouped by `request.cf.colo` / `request.cf.region` / `request.cf.asOrganization`, datacenter networks (Hetzner, AWS, Microsoft, Vercel, Google, Cloudflare) excluded |
| DNS                                                                                             | `engine.smarter.poker A 5.161.252.33`, TTL 60 s, Vercel DNS (`ns1.vercel-dns.com`); no AAAA; no other `smarter.poker` record points at the engine                                                   | `dig`, `vercel dns ls smarter.poker`                                                                                                                                                           |

## 2. Measured Round Trips

### 2.1 Engine to Database (Every Engine Call Pays This)

| Measure                                                                                     |                                                                       Ashburn engine (today) |                                                                                                                     Hetzner Hillsboro |                       Nuremberg Backup |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------: | ------------------------------------------------------------------------------------------------------------------------------------: | -------------------------------------: |
| TCP connect to the `us-west-2` pooler (5432), p50                                           |                                                          **78.9 ms** (`ssh ca-engine`, n=30) |                                                                 **5.9 ms** (Globalping probe inside Hetzner Hillsboro, AS212317, n=8) |                             167-170 ms |
| Warm REST request to the region (`GET /auth/v1/health`, reused TLS connection), p10/p50/p90 |                                                       **87 / 95 / 122 ms** (pre-check, n=30) | about **15-21 ms** (production edge logs for Cloudflare `PDX`, the colo a Hillsboro host enters: transit p50 15 ms, origin p50 21 ms) |                     196 / 210 / 512 ms |
| Production edge logs, all engine requests, 24 h (3.41 M requests from the engine's address) | origin p10/p50/p90 **86 / 105 / 176 ms**, of which Postgres/PostgREST work p50 only **7 ms** |                                                      Cloudflare `PDX`: transit p10/p50 11 / 15 ms (1.56 M requests); `SEA` 10 / 14 ms | `FRA` 186 ms, `CDG` 172 ms transit p50 |
| Cold single request (`/auth/v1/health`, Globalping HTTP, first byte)                        |                                                                                   110-241 ms |                                                                                                          30-33 ms (one outlier 96 ms) |                                    n/a |
| Engine's own measured transit floor (`/health` `eventDbBulkhead.transitFloorMs`)            |                                                                                **96-101 ms** |                                                                                                                     expected 15-25 ms |                                    n/a |

So about **90 % of every engine database call is distance**: 7 ms of work, about
95 ms of travel. Moving the engine to Hillsboro saves about **75-80 ms per round
trip** (REST 95 to about 17; session Postgres 79 to 6).

Notes on method. A cheap 401 (no key) is answered at the Cloudflare edge in
about 10 ms and never reaches Oregon, so it cannot measure distance. A call to an
absent RPC is no probe either: PostgREST spends about 1.5 s building its hint
(this is the "1.6 s cold curl" of 2026-12-16). The pre-check therefore counts only
`200` answers from `GET /auth/v1/health` with the publishable key, which are
served in `us-west-2`.

### 2.2 Players to the Engine (Moving the Engine Changes This)

TCP/ICMP round trip to Hetzner's own hosts in each location (`ash-speed` /
`hil-speed.hetzner.com`), Globalping probes plus the Ops Mac:

| From                                  |               To Ashburn (today) |    To Hillsboro |            Change |
| ------------------------------------- | -------------------------------: | --------------: | ----------------: |
| Ops Mac, Oak Lawn IL (Dan's line)     | 40-44 ms (engine itself 42.8 ms) |           69 ms | **+27 to +29 ms** |
| Chicago (GigeNET / HostHatch / tzulo) |                  19 / 21 / 25 ms | 45 / 47 / 83 ms |     +24 to +58 ms |
| Des Moines                            |                            25 ms |           44 ms |            +19 ms |
| Kansas City                           |                            32 ms |           51 ms |            +19 ms |
| Indianapolis                          |                            24 ms |           50 ms |            +26 ms |
| Detroit (one probe, poor route)       |                            25 ms |           77 ms |            +52 ms |
| Atlanta / New York (few players)      |                        17 / 6 ms |      85 / 87 ms |      +68 / +80 ms |
| Los Angeles                           |                            62 ms |           26 ms |            -36 ms |

A typical Midwest player gains **20-30 ms** per websocket round trip. Player
actions do not wait on the database on the way in (mid-hand snapshots are
detached, `EVENT_DB_MIDHAND_PRIORITY_RPCS` in
`server/src/services/supabase/eventDatabaseBulkhead.ts`), so a player sees
+20-30 ms on an action echo, against action clocks measured in seconds; that is
below what a person can notice at a poker table. The client's own direct
Supabase calls (lobby, cashier) already go to Oregon and do not change.

## 3. What the Hand Boundary Spends on Distance

From live `/health` `nextHandGap` (10-minute windows read 09:30-09:45 Chicago,
2026-12-17), dividing each phase p50 by the engine's transit floor (96 ms):

| Mode       | Phase                                                                   |                               p50 |  Round trips |   Saved at 78 ms each |            Projected |
| ---------- | ----------------------------------------------------------------------- | --------------------------------: | -----------: | --------------------: | -------------------: |
| Tournament | `load_next_hand_inputs`                                                 |                            132 ms |          1.4 |                109 ms |                23 ms |
| Tournament | `dealing` (F06 permit, hole cards, begin hand)                          |                            279 ms |          2.9 |                226 ms |                53 ms |
| Tournament | `allocate_hand_number` (p90 175-183 ms when the batch refills)          |                          13-19 ms | 0 (p90: 1.9) | 0 (p90: about 150 ms) |                13 ms |
| Tournament | **pre-deal total**                                                      |                    **435-441 ms** |  **4.1-4.4** |      **about 335 ms** | **about 100-120 ms** |
| Tournament | `await_post_hand_tasks` (settlement chain)                              |                          1,026 ms |         10.7 |          up to 835 ms |         about 190 ms |
| Cash       | `load_next_hand_inputs`                                                 |                        146-154 ms |      1.5-1.6 |            117-125 ms |          about 30 ms |
| Cash       | **pre-deal total** (with `sit_out_eviction`, `operator_floor_boundary`) |                    **191-212 ms** |  **1.5-1.6** |      **about 120 ms** |   **about 80-90 ms** |
| Cash       | `await_post_hand_tasks`                                                 | 588-6,766 ms (noisy, few samples) |         6-70 |      up to 80 % of it |                      |

What that does to the gap players see:

- **p50 gap: unchanged at 1,500 ms.** The 1,500 ms rest (`restMs`) is a floor and
  the database work already runs under it. Headroom under the rest grows from
  about 1,065 to 1,400 ms (tournament) and 1,290 to 1,410 ms (cash).
- **The tail is where it shows.** In the same windows 13 of 549 and 17 of 244
  tournament gaps exceeded `restMs + slackMs` (2,000 ms); `cashNextHandStart`
  p99 reached 6,617 ms. The slow gaps were long `dealing` (3-8 s),
  `allocate_hand_number` (4 s), `await_post_hand_tasks` (11 s) and
  `operator_floor_boundary` (18 s): chains of round trips and calls parked behind
  the event bulkhead. Every round trip in those chains gets about 5 times
  shorter, and the same bulkhead (`maxAllEventsOnTheWire` 72) carries about
  750 calls/s at a 96 ms floor against about 4,000 calls/s at 18 ms. Parts of a
  slow gap that are lock or CPU waits inside Postgres do not shrink; the
  projections above are upper bounds for the post-hand chain.
- Seat moves (`fn_move_tournament_player`), settlement commits
  (`fn_ca_commit_hand_*`) and table start-up (`start_load_table`) are the same
  round trips and speed up the same way.

## 4. The Options

| Option                                                              | Engine round trip                                                                                                                              | Player round trip (Midwest)                                                               | Cost                                                                                                                                                                                                                                    | Risk                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Keep as is**                                                   | 95 ms                                                                                                                                          | 20-25 ms                                                                                  | $0                                                                                                                                                                                                                                      | None new; the tail stays                                                                                                                                                                                                                                                                                             |
| **B. Move the engine to Hetzner Hillsboro (chosen)**                | **about 17 ms (-78 ms)**                                                                                                                       | 45-50 ms (+20-30 ms)                                                                      | **$0 recurring**: `ccx33` costs the same in `hil` as in `ash` ($165.99/mo, 3 TB traffic). One-time: the old host for up to 7 days of overlap (about $0.23/h, at most about $40) and one snapshot (about 150 GB, under $2/mo while kept) | Medium, bounded: a new IPv4 means a DNS change (TTL 60 s) and new pins (ssh alias, GitHub secrets, one law test). Rollback is a DNS flip back to an untouched host inside the same window                                                                                                                            |
| B2. Also move Backup to Hillsboro                                   | none: Backup runs against its own local copy of the database and holds no production credential (`.github/workflows/backup-engine.yml` header) | none                                                                                      | `cx53` does not exist in US locations; a `cpx51` in `hil` is $279.49/mo against $34.99/mo today                                                                                                                                         | Loses the off-site copy role: Backup also holds the encrypted storage backup (`storage-backup.yml`). **Not done.**                                                                                                                                                                                                   |
| C. Move the database to the engine's region (`us-east-1`)           | about 5-15 ms                                                                                                                                  | Players' own Supabase calls also faster (`ORD` to `us-east-1` instead of 67 ms to Oregon) | A new Supabase project (a region cannot change in place; "Migrating within Supabase" guide): a second 2XL ($410/mo) plus about 2.4 TB disk and IOPS for the whole parallel run, several weeks                                           | **High**: new project ref, so every client, edge function, workflow secret, cron job (200), webhook and storage bucket (14,874 objects) changes; 7,602 auth users must keep their sessions; a 2,005 GB logical copy of a live money ledger takes many hours and a final write freeze. Not proportionate to the gain. |
| D. Self-hosted Postgres beside the engine (`infra/self-hosted-db/`) | about 1 ms                                                                                                                                     | unchanged                                                                                 | New HA cluster, backups, on-call                                                                                                                                                                                                        | Highest: replaces the managed database. Out of scope.                                                                                                                                                                                                                                                                |

**Decision: B.** On the numbers it removes about 80 % of every engine database
round trip at no recurring cost and with a same-window rollback, for a player
round-trip increase (+20-30 ms) far smaller than the round-trip saving and
invisible against poker action clocks. C would help players' direct database
calls too but costs a full production database migration; it stays a possible
later project, not this one.

## 5. Preconditions (Custodian, Before Booking the Morning)

1. Read AGENTS.md, `docs/ENGINE-RELEASE-RUNBOOK.md` sections 1 and 4,
   `docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md` Part 1 (the 2026-12-13 host swap
   this plan follows), and `docs/ops/host-hardening-2026-12-11.md`.
2. The move morning must be a **keep-serving morning**: the 03:30 preparation run
   (`stage-engine-release.yml`) offers no candidate, so no release transaction
   runs on either host. If it selects a candidate, the move waits for the next
   morning. No owner window is invented for this (ENGINE-RELEASE-RUNBOOK 1.2).
3. `node scripts/ops/cutover-status.mjs` all green the evening before:
   `liveness=ok`, `role=leader`, `stalledTableCount=0`, `settlementStatus=ok`, no
   release, Backup or migration workflow `in_progress`.
4. ssh rules: reach hosts only by fail-closed aliases (`BatchMode yes`,
   `IdentitiesOnly yes`, the one pinned key, `ConnectTimeout`). Never retry a
   refused connection (fail2ban, 24 h ban). Never print a process command line
   or environment; compare environments by hash only.

## 6. Staging (Day D, After That Morning's 04:05 Seal; Engine Keeps Serving)

All times America/Chicago. Steps 6.1-6.7 touch nothing that serves players.

### 6.1 Record the Serving Identity and a Sync Marker

```bash
curl -s https://engine.smarter.poker/health | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("releaseSha"),d.get("instanceId"))'
ssh ca-engine 'touch /var/lib/club-arena/.host-move-marker && docker inspect --format "{{.Image}}" club-arena-engine && docker inspect --format "{{json .Config.Env}}" club-arena-engine | sha256sum | cut -c1-16'
```

Record the release SHA, image ID and the 16-character environment hash (a hash,
never the values).

### 6.2 Snapshot the Live Host (Low-Traffic Hour, 06:30-08:00)

```bash
hcloud server create-image --type snapshot --description "engine-host-move-$(date +%Y%m%d)" club-arena-engine
```

A Hetzner snapshot is taken while the server runs. Watch `/health`
(`nextHandGap`, `mainEventLoopGovernor`) during it; if the gap tail climbs, let
it finish and note it, never cancel mid-way. Snapshots are global, so the image
can boot in `hil`.

### 6.3 Quarantine Firewall and First Boot

The clone carries the engine container with `--restart always`, the crash-restart
timer and the production environment. It must not reach the database until the
window. First boot therefore happens behind a firewall whose only outbound
allowance is DNS (a Hetzner firewall with any outbound rule denies all other
outbound traffic; inbound replies stay allowed):

```bash
MAC_IP=$(curl -s https://api.ipify.org)
hcloud firewall create --name engine-quarantine
hcloud firewall add-rule engine-quarantine --direction in  --protocol tcp --port 22 --source-ips "$MAC_IP/32" --description "ops mac ssh"
hcloud firewall add-rule engine-quarantine --direction out --protocol udp --port 53 --destination-ips 0.0.0.0/0 --description "dns only"
hcloud firewall add-rule engine-quarantine --direction out --protocol tcp --port 53 --destination-ips 0.0.0.0/0 --description "dns only"

cat > /tmp/engine-hil-cloud-init.yaml <<'YAML'
#cloud-config
ssh_deletekeys: false
bootcmd:
  - [systemctl, mask, --now, club-arena-engine-crash-restart.timer, club-arena-engine-crash-restart.service, club-arena-money-health.timer, club-arena-verify.timer, atd.service]
YAML

hcloud server create --name club-arena-engine-hil --type ccx33 --location hil \
  --image <snapshot id from 6.2> --ssh-key <the Hetzner key the ca-engine alias pins> \
  --firewall engine-quarantine --user-data-from-file /tmp/engine-hil-cloud-init.yaml
```

`ssh_deletekeys: false` keeps the snapshot's ssh host keys, so the new host
presents the same key as `ca-engine`. Verify that before trusting it: the
`ssh-keyscan -t ed25519 <new ip>` fingerprint must equal the existing
`known_hosts` entry for `5.161.252.33`; a different key means stop.

### 6.4 Add the Fail-Closed Alias

In `~/.ssh/config` on the Ops Mac, copy the `ca-engine` block as
`Host ca-engine-next <new ip>` with `HostName <new ip>` and the same
`User`, `IdentityFile`, `IdentitiesOnly yes`, `BatchMode yes`,
`PreferredAuthentications publickey`, `NumberOfPasswordPrompts 0` and
`ConnectTimeout`. Add `<new ip> ssh-ed25519 <the same key>` to `known_hosts`.

### 6.5 Disarm the Container, Then Lift the Quarantine

Still behind `engine-quarantine` (the engine cannot reach the database even if it
starts):

```bash
ssh ca-engine-next 'docker update --restart=no club-arena-engine && docker stop --time 30 club-arena-engine; for c in sp-autoheal sp-alertmanager sp-prometheus sp-grafana sp-engine-health-exporter sp-node-exporter; do docker update --restart=no $c && docker stop $c; done; docker ps -a --format "{{.Names}} {{.Status}}"; systemctl is-enabled club-arena-engine-crash-restart.timer club-arena-money-health.timer club-arena-verify.timer'
ssh ca-engine-next 'docker inspect --format "{{.Image}}" club-arena-engine && docker inspect --format "{{json .Config.Env}}" club-arena-engine | sha256sum | cut -c1-16'
```

Expect: `club-arena-engine` and the six `sp-*` monitoring containers exited (a
clone's Alertmanager must never page about an engine that is stopped on
purpose), the three timers `masked`, image ID and environment hash equal to 6.1. Then swap firewalls (the production firewall
`engine-public` allows 22, 80, 443 and ICMP in and all outbound):

```bash
hcloud firewall apply-to-resource engine-public --type server --server club-arena-engine-hil
hcloud firewall remove-from-resource engine-quarantine --type server --server club-arena-engine-hil
```

### 6.6 Pre-Check: Measure the Gain Before Anything Moves

```bash
node scripts/ops/engine-db-proximity-precheck.mjs --candidate ca-engine-next --player-probes --json-out /Volumes/SmarterArchives/agent-evidence/engine-db-proximity-precheck-$(date +%Y%m%d).json
```

It probes both hosts (pooler TCP, warm regional REST, Cloudflare colo, Hetzner
location), the player side from the Ops Mac and Midwest Globalping probes, and
projects the live `/health` boundary phases. **GO** (exit 0) needs: candidate REST
p50 at most 30 ms, candidate pooler TCP p50 at most 15 ms, at least 50 ms saved
per round trip, and Ops Mac player RTT up by at most 45 ms. Exit 1 is NO-GO: delete
the candidate (`hcloud server delete club-arena-engine-hil`) and record why.
Exit 2 is "could not measure": fix the measurement, never move on a guess.

### 6.7 Caddy on the New Host

Caddy's certificate for `engine.smarter.poker` came with the snapshot
(`/var/lib/caddy`), so the new host serves TLS for the name before DNS moves.
Renewal works once DNS points at it. Confirm the expiry is more than 7 days out:

```bash
curl -s --resolve engine.smarter.poker:443:<new ip> -o /dev/null -w '%{http_code} %{ssl_verify_result}\n' https://engine.smarter.poker/health
```

`502` with `ssl_verify_result 0` is the expected answer while the engine is stopped.

### 6.8 Same-Window Pin Changes, Prepared as One PR (Merge in the Window)

Prepare, do not merge yet:

- `scripts/ops/cutover-status.mjs` `ENGINE_HOST` to the new address.
- `tests/an-agent-cannot-lock-the-mac-out-of-production.law.test.ts` `HOSTS`:
  add the new address (keep the old one until it is deleted) so the fail-closed
  law covers the new host.
- `infra/security/hetzner-host-hardening/firewall/ca-engine-egress.ufw.sh`
  header, `docs/ops/host-hardening-2026-12-11.md`,
  `docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md` status table, `CLAUDE.md` and
  `AGENTS.md` lines that name `5.161.252.33`, and the rest of
  `git grep -n "5\.161\.252\.33" -- ':!docs/evidence' ':!.agent' ':!docs/handoffs'`.
- GitHub secrets (not in the tree): `HETZNER_HOST` to the new address and
  `HETZNER_HOST_KEY` to `<new ip> ssh-ed25519 <same key>`.

## 7. The Window (Day D+1, 03:30-04:05 America/Chicago)

| Time  | Step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 03:30 | Confirm the preparation run ended keep-serving (section 5 item 2). If not: abort, the move waits a day. Rerun 6.6 quickly (`--samples 15`); GO required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 03:58 | The last-hand notice goes out as every day.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 04:00 | Wait for the daily break's freeze (`/health` `maintenance.phase` frozen, zero hands in flight). Then on the old host: `ssh ca-engine 'docker update --restart=no club-arena-engine && docker stop --time 30 club-arena-engine && systemctl stop club-arena-engine-crash-restart.timer club-arena-money-health.timer club-arena-verify.timer && for c in sp-autoheal sp-alertmanager sp-prometheus sp-grafana sp-engine-health-exporter; do docker update --restart=no $c && docker stop $c; done; sync'`                                                                                                                                     |
| 04:01 | Copy the host state written since the marker, relayed through the Mac (no host-to-host keys): `ssh ca-engine 'cd /var/lib/club-arena && find . -newer .host-move-marker -type f -print0 \| tar --null -T - -czf -' \| ssh ca-engine-next 'tar -C /var/lib/club-arena -xzf -'`                                                                                                                                                                                                                                                                                                                                                                |
| 04:02 | Start the identical container on the new host and re-arm its timers: `ssh ca-engine-next 'docker update --restart=always club-arena-engine && docker start club-arena-engine && systemctl unmask club-arena-engine-crash-restart.timer club-arena-engine-crash-restart.service club-arena-money-health.timer club-arena-verify.timer atd.service && systemctl start club-arena-engine-crash-restart.timer club-arena-money-health.timer club-arena-verify.timer && for c in sp-node-exporter sp-engine-health-exporter sp-prometheus sp-grafana sp-alertmanager sp-autoheal; do docker update --restart=always $c && docker start $c; done'` |
| 04:02 | Point DNS: `vercel dns rm <record id of engine A>` then `vercel dns add smarter.poker engine A <new ip>` (keep TTL 60). Record the old record ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 04:02 | Catch stale resolvers: on the old host, replace the Caddy site for `engine.smarter.poker` with a proxy to the new host (`reverse_proxy https://<new ip> { transport http { tls_server_name engine.smarter.poker } }`), keep the old Caddyfile as `Caddyfile.pre-host-move`, `caddy reload`. A player whose resolver still holds the old address reaches the new engine through it.                                                                                                                                                                                                                                                           |
| 04:03 | Verify (section 8). Merge the 6.8 PR and update the two GitHub secrets. Switch the `ca-engine` alias block to the new address; keep the old host as alias `ca-engine-ash`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 04:05 | Window closes. Run section 8 again at 04:15 and 04:30.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`docker start` runs the exact container `engine-up.sh` created (same image,
same run-spec, environment hash proven equal in 6.5); nothing about the engine
release changes, only the host. The release transaction machinery
(`club-arena-engine-release-v1@.service`, intake path unit) came with the
snapshot and receives the next release through the updated `HETZNER_HOST`.

## 8. Verification

1. `curl -s https://engine.smarter.poker/health`: `releaseSha` equal to 6.1, a
   new `instanceId`, `liveness ok`, `leadership.role leader`,
   `settlementStatus ok`, `wholeFleetStalled false`, hands dealing within ten
   minutes, `maintenance.phase` idle after the break.
2. `/health` `eventDbBulkhead.transitFloorMs` at most 30 (was 96-101). This is the
   proof the move did what it was for.
3. `dig +short engine.smarter.poker` from the Mac and from `1.1.1.1` / `8.8.8.8`
   shows the new address.
4. `node scripts/ops/cutover-status.mjs` all green (after the 6.8 PR merges).
5. `node scripts/ops/engine-db-proximity-precheck.mjs --baseline-only` now reports
   the new host as baseline with REST p50 about 15-25 ms.
6. At +3 h: `node scripts/ops/post-cutover-audit.mjs --exploit-split-at <04:02 instant>`
   (AGENTS.md: after any engine cutover), and compare `nextHandGap` p95/max and
   `cashNextHandStart` p99 with the pre-move readings in section 3.

## 9. Rollback (Same Window, Under Five Minutes)

Trigger: any section 8 item 1 or 2 failing by 04:05, settlement blocked, or
players unable to connect.

1. `ssh ca-engine-next 'docker update --restart=no club-arena-engine && docker stop --time 30 club-arena-engine'`
2. DNS back: remove the new `engine` A record, add `engine A 5.161.252.33`.
3. Old host: restore `Caddyfile.pre-host-move`, `caddy reload`, then
   `docker update --restart=always club-arena-engine && docker start club-arena-engine`
   and start the three timers and the five `sp-*` containers stopped at 04:00
   (`docker update --restart=always` each, then `docker start`). If the new engine wrote host
   state, relay it back the way 04:01 did (marker: the 04:00 stop).
4. Do not merge the 6.8 PR (or revert it); put the secrets back.
5. Keep `club-arena-engine-hil` stopped for diagnosis; delete it once the cause
   is recorded.

The old Ashburn host stays intact, stopped and reachable as `ca-engine-ash` for
7 days. Then: delete server `180334729` (`hcloud server delete`), release Primary
IP `5.161.252.33`, remove its alias, `known_hosts` line and `HOSTS` entry, and
delete the snapshot.

## 10. What Executing This Requires

- The custodian (release-custody lane) and one keep-serving morning.
- Spending: one new `ccx33` in `hil` ($165.99/mo, the same as the `ash` host it
  replaces) plus at most about $40 of overlap and the snapshot; net recurring
  change $0.
- Production changes in the window: the engine host, the `engine.smarter.poker`
  A record (Vercel DNS), the `HETZNER_HOST` and `HETZNER_HOST_KEY` secrets, the
  Mac's ssh alias, the 6.8 PR.
- Unchanged: the database, the engine release, the Backup host and its
  certification route, the client origin and TURN server.
