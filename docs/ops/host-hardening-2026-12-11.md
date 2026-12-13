# Host and CI hardening record, 2026-12-11

> **Post-migration fleet note (2026-12-12/13):** The table and audit below record
> the live hosts as observed on 2026-12-11. Subsequent right-sizing migrated
> `engine-01` (`5.161.252.33`) to `ccx33` server `180334729`, replaced the
> retired Ashburn `ccx33` Backup host (`5.161.236.0`) with Nuremberg `cx53`
> `club-arena-engine-standby-cx53` (`49.13.232.218`), and replaced retired
> `estate-ci-1` (`cpx31`) with the Ashburn `cpx11` `ca-static` static origin
> keeping Primary IP `5.161.121.210` and firewall `ca-static-public`.

Security swarm (infrastructure lane), session
`session_01UxDLnHAUJVFuPPi8J3Ktkk`. Every live change below is reversible with
the command given, was made outside the engine process, and was verified with a
fresh SSH login while a second session was held open. No engine container was
restarted (engine-01 `club-arena-engine` StartedAt unchanged before and after;
`/health` liveness ok, 10 active tables during the change).

## Hosts audited (read-only first)

Reached only through the fail-closed aliases (`ssh ca-engine`, `ssh ca-backup`,
CLAUDE.md 1.2.5). The static origin has no Mac alias by design (it is reached
by the publisher's `ci` user from GitHub), so it was audited from outside and
through the Hetzner Cloud API only.

|                                               | engine-01 `5.161.252.33` (resized to `ccx33` `180334729` on 2026-12-13)                                                                                                                               | Retired Backup `5.161.236.0` (replaced 2026-12-12 by CX53 `49.13.232.218`)                           | ca-static `5.161.121.210` (audited on retired `estate-ci-1` `cpx31`; now `cpx11`) |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| OS                                            | Ubuntu 24.04.4, kernel 6.8.0-155                                                                                                                                                                      | same                                                                                                 | Ubuntu 24.04                                                                      |
| Hetzner Cloud firewall                        | `engine-public`: tcp 22, 80, 443, ICMP                                                                                                                                                                | `workers-ssh-only`: tcp 22, ICMP                                                                     | **none** (fixed, see below)                                                       |
| Reachable from outside (checked from the Mac) | 22, 80, 443                                                                                                                                                                                           | 22                                                                                                   | 22, 80, 443                                                                       |
| Listening, all addresses                      | sshd 22, Caddy 80/443 (+udp 443), docker-proxy 8080 (engine), node_exporter 9100                                                                                                                      | sshd 22, docker-proxy 54321 (Supabase Kong), 54322 (Postgres)                                        | n/a                                                                               |
| Listening, loopback only                      | Caddy admin 2019, Grafana 3001, Prometheus 9090, Alertmanager 9093                                                                                                                                    | Backup engine 18080                                                                                  | n/a                                                                               |
| ufw                                           | active, default deny in; 22, 80, 443; 9100 only from docker bridges                                                                                                                                   | **inactive** (the cloud firewall is the only filter)                                                 | n/a                                                                               |
| sshd (effective `sshd -T`)                    | PasswordAuthentication no, PermitRootLogin without-password, X11Forwarding **yes**                                                                                                                    | PasswordAuthentication **yes**, PermitRootLogin without-password, X11Forwarding **yes**              | n/a                                                                               |
| fail2ban                                      | active, sshd jail, maxretry 4, bantime 24 h, GitHub Actions ranges in ignoreip; 22 banned now                                                                                                         | **not installed**                                                                                    | n/a                                                                               |
| unattended-upgrades                           | installed, enabled, security origins on                                                                                                                                                               | same                                                                                                 | n/a                                                                               |
| Pending updates                               | 78 upgradable, none from a security pocket, no reboot required                                                                                                                                        | 54 upgradable, none security, no reboot required                                                     | n/a                                                                               |
| Accounts with a login shell                   | root, **openclaw** (uid 996, locked password, no keys, no processes, no crontab: retired)                                                                                                             | root                                                                                                 | n/a                                                                               |
| root authorized_keys (fingerprint, comment)   | `SHA256:lDmUhrgF...` "smarter.poker hetzner rotation 2026-08-16"; `SHA256:fK6di6EA...` "smarter.poker@deploy"; `SHA256:FqyurOaB...` "claude-sandbox-deploy"; `SHA256:ITscx1Qo...` "smarter.poker@Mac" | the same four, plus `SHA256:lDmUhrgF...` a second time with comment "smarter.poker" (duplicate line) | n/a                                                                               |
| Docker published on 0.0.0.0                   | `club-arena-engine` 8080 (blocked by the cloud firewall; Docker bypasses ufw)                                                                                                                         | Supabase Kong 54321, Postgres 54322 (blocked by the cloud firewall; ufw inactive)                    | n/a                                                                               |
| Hetzner backups                               | **disabled**                                                                                                                                                                                          | **disabled**                                                                                         | **disabled**                                                                      |

All seven servers in the Hetzner project have backups disabled
(`backup_window` null). Reported only; enabling them is a billing decision
(20 % of the server price) and is not done here.

`club-arena-turn` (`178.156.160.206`, the voice TURN relay and the address of the
host compromised in August, since rebuilt) also has **no** cloud firewall:
22, 3478 answer from outside. It has no Mac alias, so it was not audited
from inside; it should get a cloud firewall matching its coturn ports
(`scripts/install-turn-relay.sh`: 3478 tcp/udp plus its relay range) after
someone reads its live `turnserver.conf`.

## Changed live

1. **ca-static: Hetzner Cloud firewall `ca-static-public` (id 12331467)** created and
   applied to `estate-ci-1` (subsequently carried over to the replacement Ashburn
   `cpx11` `ca-static` host on Primary IP `5.161.121.210`): tcp 22, 80, 443, udp 443, ICMP in; outbound
   unrestricted (stateful). Before it the host had no network filter in front
   of it at all. Verified after: 22/80/443 still answer from outside,
   `https://ca-static.smarter.poker/build-info.json` 200,
   `https://smarter.poker/hub/club-arena/build-info.json` 200.
   Revert (historical `estate-ci-1` command; target current `ca-static` server name): `hcloud firewall remove-from-resource ca-static-public --type server --server <ca-static-server>`.
2. **Backup host sshd drop-in** `/etc/ssh/sshd_config.d/00-smarter-hardening.conf`:
   `PasswordAuthentication no`, `KbdInteractiveAuthentication no`,
   `PermitRootLogin prohibit-password`, `PermitEmptyPasswords no`,
   `X11Forwarding no`. Password login was the entry vector of the
   2026-08-15 compromise (`.agent/audits/2026-08-15-SECURITY-INCIDENT-engine-host-compromise.md`);
   root's password is locked there, so it was not exploitable today, but the
   door is now shut by configuration. `sshd -t` passed, `systemctl reload ssh`
   (existing sessions kept), fresh `ssh ca-backup` login verified.
   Revert: `rm /etc/ssh/sshd_config.d/00-smarter-hardening.conf && systemctl reload ssh`.
3. **engine-01 sshd drop-in**, same file and contents (effective change:
   `X11Forwarding no`; the rest was already in force). Same validation, reload
   and fresh-login check. Port forwarding is left on (agents tunnel to Grafana).
4. **engine-01: retired `openclaw` account's shell set to `/usr/sbin/nologin`**
   (password already locked, no keys, no processes, no crontab).
   Revert: `usermod -s /bin/bash openclaw`.
5. **GitHub: fork pull-request workflow approval** changed from
   `first_time_contributors` to `all_external_contributors` on
   Smarter-Software-PIQ (org), Smarter-Poker-Club-Arena, Smarter-Poker-World-Hub,
   smarter-poker-commander, smarter-poker-workers and commander-shared. A
   stranger whose first trivial PR was merged could previously run every
   `pull_request` workflow (including on the org's paid larger runners in the
   `club-arena-ci` group, which allows public repositories) without anyone
   approving it. Revert: `gh api -X PUT repos/<r>/actions/permissions/fork-pr-contributor-approval -f approval_policy=first_time_contributors`.

## Not changed, and why

| Finding                                                                                               | Severity                                                | Why not changed now                                                                                                                                                             | What it needs                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup host ufw inactive; Supabase Kong 54321 and Postgres 54322 published on 0.0.0.0                 | Medium (mitigated: cloud firewall admits only 22)       | Enabling ufw does not filter Docker-published ports, and re-publishing those containers on 127.0.0.1 restarts the Backup stack, which the Backup certification owns             | Publish the standby Supabase on 127.0.0.1 in the Backup provisioning, through `backup-engine.yml`'s owner (release-custody lane)                     |
| engine-01 publishes the engine on `0.0.0.0:8080` (`server/scripts/engine-up.sh`, `-p "${PORT}:8080"`) | Low (mitigated: cloud firewall)                         | Changing the publish recreates the engine container: a cutover change. Prometheus scrapes `host.docker.internal:8080`, so a plain `127.0.0.1:` bind would also blind monitoring | Publish on `127.0.0.1` and the docker bridge gateway, or move the scrape onto the compose network; release-custody lane, through a certified cutover |
| No fail2ban on the Backup host                                                                        | Low (password auth now off, single-port cloud firewall) | A new jail is how the Mac got banned for 24 h on 2026-11-07; not worth that risk for a key-only host                                                                            | If wanted: copy engine-01's jail including `refresh-fail2ban-allowlist.sh` and the Mac's address in `ignoreip`                                       |
| Duplicate `authorized_keys` line on the Backup host (same key, two comments)                          | Info                                                    | Harmless; removing a key line on a production host is not "clearly safe" without the key owner                                                                                  | Dedupe at the next key rotation                                                                                                                      |
| `claude-sandbox-deploy` key on both hosts                                                             | Info                                                    | Present since August and still in use by cloud agent sessions as far as the record shows                                                                                        | Confirm at the next key rotation                                                                                                                     |
| `/metrics` and `/ws-metrics` public on engine.smarter.poker                                           | Low (by design; seat mix withheld from strangers)       | Product decision recorded in `http/publicStranger.ts`                                                                                                                           | See `docs/security/engine-flood-protection.md` option C                                                                                              |
| GitHub Actions `allowed_actions: all`, SHA pinning not required                                       | Low                                                     | Requiring SHA pins breaks every workflow that uses a tag today                                                                                                                  | Pin third-party actions by SHA, then turn on `sha_pinning_required`                                                                                  |

## GitHub Actions audit (pwn-request patterns)

All five public repositories (World Hub 57 workflows, Commander 9, workers 7,
commander-shared 6, Club Arena 252) were read from `origin/main`:

- **No workflow checks out or executes pull-request code under
  `pull_request_target` or `workflow_run`.** Every such workflow checks out the
  default branch; credentialed agent workflows (`agent-autopilot`,
  `agent-open-pr`, `dispatch-merged-migrations`, `money-trigger-recovery`,
  `pr-engine-doors`, `window-migrations-install-before-merge`) refuse forks with
  `head.repo.full_name == github.repository`; every `workflow_run` consumer
  requires `head_repository.full_name == github.repository` and, where it
  matters, `head_branch == 'main'` and the source workflow's path.
- **No script injection:** a YAML-level scan of every `run:` and
  `github-script` body found no interpolation of PR title, body, branch, label,
  comment, commit message or `workflow_run` head branch; those values are
  passed through `env:` only.
- **No `issue_comment`, `issues`, `discussion` or review triggers** anywhere.
- **No self-hosted runners registered** (repository and organization lists are
  empty). `runner-maintenance.yml` targets `[self-hosted, estate-linux]` but is
  `repository_dispatch` only (needs a write token) and would find no runner.
  Org larger runners (`ca-linux-4core`, `ca-linux-8core`, `ca-linux-delivery`)
  are GitHub-hosted.
- **Caches:** fork `pull_request` runs write caches scoped to
  `refs/pull/N/merge`, which base-branch and `pull_request_target` runs cannot
  read; no privileged workflow restores a cache a fork can write.
- **Default `GITHUB_TOKEN`:** read-only on all five repositories and the org,
  `can_approve_pull_request_reviews` false.
- Club Arena `hand-path-shared-writes`, `settlement-lane-doctrine` and
  `migration-ledger-reconciled` run main's own script with the Supabase key on
  fork pull requests too. They read no pull-request content except a
  regex-filtered list of migration filenames, so a fork cannot steer them.
  A same-repository guard was deliberately **not** added: a job skipped by `if:`
  reports success to a required check, which would make a fork PR look
  verified. With approval now required for every outside contributor, a fork
  cannot start them unreviewed.
