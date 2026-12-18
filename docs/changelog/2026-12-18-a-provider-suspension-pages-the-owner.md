# A Provider Suspension Pages The Owner (2026-12-18)

## What Happened

All times America/Chicago, December 18, 2026.

| Time     | Event                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 04:50:42 | Every Hetzner server stops answering in the same minute: the engine (Ashburn), the client static origin (Ashburn), the Backup host (Nuremberg) |
| 04:52    | `StallWatchBlind` (source `ca-stall-watch`) fires from the database side                                                                       |
| 06:00    | `EngineUnreachable` (source `engine-crash-alarm`, the outside watch on the database host) fires                                                |
| 10:05    | The owner pays the overdue invoice (about)                                                                                                     |
| 10:16    | The provider lifts the block (about), 11 minutes after payment                                                                                 |
| 10:16:58 | The engine process restarts itself                                                                                                             |
| 10:18:28 | The first hand is dealt                                                                                                                        |

5 hours 28 minutes with no hand dealt. The cause was the hosting account: the
provider suspended the account's products, blocking the servers' addresses,
for an overdue invoice. The card on file had bounced on November 28, and on
October 28 the month before. Only the owner can pay a provider.

The same class of failure happened nine days earlier, when the smarter.poker
registration lapsed (`docs/changelog/2026-12-17-a-lapsing-domain-or-certificate-reaches-the-owner.md`):
an owner-only payment, and nothing that told the owner in time.

## Why Nothing Reached The Owner

- Alertmanager and Prometheus run on engine-01. Everything they deliver went
  down with the host.
- The one watch outside the provider, `fn_ca_engine_crash_watch_tick` (pg_cron
  on the database host), read only the engine. It could say "engine
  unreachable" and nothing more.
- That watch treats 04:00 to 06:00 as maintenance
  (`fn_ca_engine_quiet_reason`), so its page waited 70 minutes, until 06:00.
- Both alerts became reliability incidents that sat escalated and unclaimed.
  Neither said that the next move was a payment only the owner could make.
- No runbook mentioned a provider suspension. An agent took about 35 minutes
  to read "three hosts in two regions dark at once" as the provider account.

## What Changed

Migration `20261218164513`, one transaction:

- The outside tick reads a second, independent provider host. When the engine
  read gets no HTTP answer, the same tick reads
  `https://ca-static.smarter.poker/build-info.json`, bounded at 1.5 seconds,
  through the same handle and with the same restore of the shared options. No
  new cron job: a failing tick spends at most 9.5 of its 12 seconds.
- `ca_provider_probe_failure_kind` names what one read saw: `answered` (any
  HTTP status), `connection` (TCP never connected) or `unattributed` (a
  TLS-phase failure, a name that did not resolve, a read that connected and
  then stalled).
- `fn_ca_provider_hosts_watch_step` gives each tick one verdict:
  - `answering`: either host returned an HTTP status.
  - `dark`: both reads failed at connection level, the control read through
    dns.google answered with the delegation intact, neither failure has the
    December 9 near-prober signature, and no engine lease was written in the
    last 30 seconds.
  - `maintenance_break`: a recorded engine break covers the instant. This
    reuses the break rows of the engine watch's quiet rule, not its blanket
    04:00 to 06:00 window.
  - `could_not_tell`: anything else. It pages nobody; two in a row end an
    undeclared stretch.
- `ProviderHostsUnreachable` (source `provider-hosts-watch`, critical) is
  recorded once the stretch has been dark for 180 seconds with at least 8 dark
  samples, again every 12 hours while it lasts, and resolved on the first tick
  either host answers. Basis for 180 seconds: 12 ticks of 15 seconds; longer
  than the 41-second reachability failure of December 4 and the about 2
  minutes an engine is down inside a scheduled cutover, which never touches
  the origin. `EngineUnreachable` keeps its own rule and page.
- The owner page route gains the kind `hosting_account` with its own episode
  clock: "Hosting Account Needs A Look", with the alert's own words (every
  server at the hosting provider stopped answering at once; check the
  provider's invoices and status page first; recovery is automatic after
  payment; the time in Central). One page per episode and a reminder after 12
  hours, the cadence every kind on that route shares.
- Migration `20261218164602` (data only) classifies the alert
  `monitoring_self`, as `20261217185313` did for the expiry alerts.
- `docs/runbooks/engine-down.md` gains "Every Host Dark At Once": the
  signature, the cause class, what an agent must not do (no SSH retry, no
  deploy), what the owner does, and what to verify after.

Replayed against this change, today's outage is declared at 04:53:42 and the
owner is paged then, not told nothing for five hours.

## Decisions

- The route kind is `hosting_account`, not `provider_account`: the source
  `provider-account-watch` (20261212000543) already means something else, a
  change to an account's tokens, members or rules.
- The origin is read only when the engine gave no HTTP answer. A healthy tick
  costs nothing more, and an engine that answers is proof enough that the
  provider is serving.
- The provider step runs after the engine step and inside its own handler: a
  failure in it is a warning and a recorded error, never a lost engine page.
- The lease guard reads every engine's leases, not one instance's: any engine
  writing to the database from the provider's network means the provider is
  not dark.
- No Messenger message (owner decision "NARROW", 2026-12-10): only the
  governed page route.
- What the page inherits from `fn_ca_engine_quiet_reason`, and what it does
  not. This change calls that function as it stands and does not redefine it.
  It honours only its two break answers ("a maintenance break was in
  progress", "inside a logged maintenance break"), so a recorded cutover holds
  the verdict. It does not honour the blanket 04:00 to 06:00 answer: a
  suspension at 04:50 is declared at 04:53, with or without the separate
  change that removes that window from the engine watch. `EngineUnreachable`
  itself still follows the whole quiet rule and, until that change lands,
  still waits until 06:00 for an outage that starts inside the window. If
  the two break answers are ever reworded, the exclusion stops matching (the
  page then fires during a break only if both hosts are also dark for 180
  seconds) and the law test fails naming it.
- The episode state is two relations of this change's own
  (`ca_provider_hosts_watch_state`, `ca_provider_hosts_events`). Nothing is
  added to `ca_engine_crash_episode` or `ca_engine_crash_watch_state`.

## Proof

- `scripts/ci/test-a-provider-suspension-pages-the-owner.py` on native
  PostgreSQL 16 (run by hand before merge; no workflow carries it yet, so a
  later change to these functions should re-run it): rebuilds the owner page route from the
  production fixture through every later patch with its md5 pins (c25df0b5
  then 88c7c880), confirms the tick pre-image is the one `20261210104822`
  recorded (d2bd3db1), installs the migration with its in-file probes, checks
  its `@live-proof`, then runs the real tick against a stand-in pgsql-http: 53
  checks, including today's timeline replayed tick by tick.
- The migration's own probes: one host down, three kinds of blind prober,
  both dark before and at 180 seconds, one alert per episode, the resolve, and
  two firing rows paging the owner once. Each unwinds.
- `tests/a-provider-suspension-pages-the-owner.law.test.ts` pins the second
  read, the verdicts, the threshold and its basis, the route, the
  classification and the runbook section, and refuses a later migration that
  drops any of them.

## What This Does Not Do

- It cannot see an invoice before the provider acts. No agent tool can read
  the provider's billing, so the advance warning still depends on the
  provider's own emails and on a working card on file.
- It shortens the outage. It does not prevent it.
- It does not ask the provider. The Hetzner Cloud API reports
  `public_net.ipv4.blocked` for each server, and a read-only token for it
  exists in another lane's tooling. That is a possible direct signal for a
  later change. It is recorded here, not built.
- It does not watch the Backup host. Two hosts in one location decide the
  verdict; a provider fault confined to Ashburn reads the same as a
  suspension, and the runbook's first step tells the two apart.
- It has not run on production. The exact error text pgsql-http reports for a
  blocked address there was not available; the classifier covers curl's
  connection timeout and refusal wordings, and an unrecognised wording is
  `could_not_tell`, which pages nobody. The first read of
  `ca_provider_hosts_watch_state.last_result` during any engine outage will
  show the wording production produces.
- The page is a notification row in the database. Its delivery to a phone
  uses the platform's existing push path, which this change does not alter or
  prove.
