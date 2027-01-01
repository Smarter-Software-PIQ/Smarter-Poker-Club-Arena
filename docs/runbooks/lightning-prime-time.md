# Lightning Prime Time Runbook

Owner ruling (Dan, 2026-12-19 13:26 Central, superseding 2026-12-17 20:49):
NLH .50/1.00 Lightning and PLO4 .50/1.00 Lightning run with **12–18 players
(floor 14, target 18) on 2–3 six-max tables, 10:00 AM to 1:00 AM Central,
every day of the week**. This runbook covers every alert that guards that window. Each
Lightning alert names its section here in `financial_alerts.context.runbook`
(`docs/runbooks/lightning-prime-time.md#<check>`, attached by
`fn_lightning_alert_raise` since `20261219003904`).

All times are Central (America/Chicago). Production is read-only for agents:
every query below is a bounded read for `execute_sql`. Fixes go through a
migration (`node scripts/new-migration.mjs "<what>"`) or an engine change and
the 3-hourly cycle (merge 10-27 minutes after 1:10, 4:10, 7:10, 10:10).

| Game                                | `cash_games.id` (cluster)              |
| ----------------------------------- | -------------------------------------- |
| NLH .50/1 Lightning (Midway Union)  | `57ca90e4-815e-4081-a5d2-1f10522d95c7` |
| PLO4 .50/1 Lightning (Midway Union) | `f26f6efa-2470-49e7-8e96-6128f4d0cdb5` |

## The evening at a glance

| Time (Central)        | What runs                                                                                                   | Where it reports                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| every 5 min, any hour | `fn_lightning_prime_time_check` (cron `lightning-prime-time-check-5m`)                                      | `prime_time_config`                               |
| 9:30 AM               | Ramp starts (window minus `ramp_minutes`, 30)                                                               | `prime_time_ramp` from 9:45 AM                    |
| 10:00 AM              | Window opens (runs overnight until 1:00 AM next day; organic taper 1:00–2:00 AM; stays open if humans play) | `prime_time_floor` from 10:15 AM through 1:00 AM  |
| 3:17 PM               | Afternoon rehearsal of tonight's build (`lightning-afternoon-rehearsal.yml`; 3:47 PM backstop)              | `evening_rehearsal`                               |
| every 5 min           | `fn_cash_lightning_experience_rollup` (cron `lightning-experience-rollup-5m`)                               | `person_experience`                               |
| every minute          | `fn_lightning_alert_sweep`                                                                                  | `latency_regression`, `stranded_anchor_seat`, ... |
| any time              | Backup certification of an engine candidate                                                                 | `backup_certification`                            |
| 1:15 AM               | Daily report: `SELECT public.fn_lightning_prime_time_evening_report(current_date - 1);`                     | the report                                        |

Everything open right now:

```sql
SELECT created_at AT TIME ZONE 'America/Chicago' AS raised, severity,
       context ->> 'check' AS check, context ->> 'runbook' AS runbook, message
  FROM public.financial_alerts
 WHERE source = 'lightning_alerts' AND NOT resolved
 ORDER BY created_at DESC LIMIT 50;
```

## prime_time_config

**Means:** a ruled game cannot meet its ruling at all, at any hour: the game is
missing or switched off, Lightning is switched off for it, its Lightning OFF
line is at or above the ruled floor (it would stand down at 15), or it
converts above the pool it is filled to. Critical. Raised by
`fn_lightning_prime_time_check`; closes itself on the next healthy read.

**Queries:**

```sql
SELECT p.*, cg.enabled, cg.lightning_enabled, cg.cluster_mode, cg.handedness,
       public.fn_cash_cluster_lightning_thresholds(p.game_id) AS thresholds
  FROM public.cash_lightning_prime_time p JOIN public.cash_games cg ON cg.id = p.game_id;
```

**Owner lane:** Lightning prime time (`claude-lightning-crowd`).

**Fix path:** a switched-off game or Lightning flag is a configuration change
(migration). An OFF line at or above the floor means someone changed the game's
`ruleset_snapshot -> 'lightning'` or the specification in
`fn_cash_cluster_lightning_thresholds_probe`; restore the ruled floor
(`tests/lightning-prime-time-reaches-its-crowd.law.test.ts` says what must
hold).

## prime_time_ramp

**Means:** from 30 minutes before the window (4:30 PM) a ruled game does not
have two rings seated on two live tables, so the floor will not be there at
5:00 PM. Critical.

**Queries:**

```sql
SELECT checked_at AT TIME ZONE 'America/Chicago' AS at, game_id, in_window, cluster_mode,
       players, people, live_tables, ok
  FROM public.cash_lightning_prime_time_checks
 WHERE checked_at > now() - interval '2 hours' ORDER BY checked_at DESC LIMIT 40;
SELECT * FROM public.fn_lightning_prime_time_targets();
SELECT * FROM public.fn_cash_prime_time_census('563279fc-c09a-48a6-b487-c4f34f289095');
SELECT public.fn_ca_lightning_pool_needs_ring('563279fc-c09a-48a6-b487-c4f34f289095'),
       public.fn_cash_hourly_feeder_admissible('563279fc-c09a-48a6-b487-c4f34f289095');
```

**Owner lane:** Horse refill/departures (`claude-lightning-refill`) for the
fleet filling the pool; Horse ramp/taper/wait tuning (`claude-lightning-tune`)
for arrival pacing; Lightning prime time (`claude-lightning-crowd`) for the
must-move door and targets.

**Fix path:** `targets` empty inside the ramp means the fleet is not reading
prime time (engine `HorseFleetManager` lost the read). Targets present but few
players means the fleet is not admitting (`fn_lightning_horse_admit_paced`,
fleet logs on the engine). `needs_ring` true and `admissible` false means the
must-move door refuses the next table.

## prime_time_floor

**Means:** from 5:15 PM a ruled game has fewer than 15 players or fewer than 2
live tables. Critical. Closes on the first in-window read at the floor.

**Queries:** the `prime_time_ramp` queries, and the evening so far:

```sql
SELECT public.fn_lightning_prime_time_evening_report(NULL);
```

**Owner lane:** as `prime_time_ramp`.

**Fix path:** as `prime_time_ramp`. If players are there but tables are one,
the pool is not opening rings (`fn_ca_lightning_pool_needs_ring`). If the game
dropped out of Lightning (`cluster_mode` must_move) look for a drain or freeze
in `lightning_cluster_drain` / `lightning_cluster_control`.

## prime_time_taper

**Means:** during the organic wind-down (`01:00–02:00` Sun–Thu, `02:00–03:00` Fri–Sat), either the pool collapsed immediately to 0 players within 10 minutes of taper start, or more than 2 players whose sessions began before the taper ended are still seated 15+ minutes after it, with 0 humans and no dwell active. Horses who sat down again after closing are not counted (2026-12-24): they may start these games at any hour. Warning (key `lightning_prime_time_taper:<game>`), raised by `fn_cash_lightning_taper_health` inside `fn_lightning_prime_time_check`; closes automatically on the next healthy read.

**Queries:**

```sql
SELECT public.fn_lightning_prime_time_state('57ca90e4-815e-4081-a5d2-1f10522d95c7'),
       public.fn_cash_prime_time_census('57ca90e4-815e-4081-a5d2-1f10522d95c7'),
       public.fn_cash_cluster_human_demand('57ca90e4-815e-4081-a5d2-1f10522d95c7');
```

**Owner lane:** Lightning prime time (`claude-lightning-crowd`) and Horse refill/departures (`claude-lightning-refill`).

**Fix path:** If collapsed too fast, verify `fn_cash_cluster_human_demand` `taper_hold` and `HorseSessionRotator` taper pacing. If Horses remained stranded post-taper, inspect `fn_ca_lightning_reap_orphaned_sessions` for ghost open `lightning_pool_session` rows or stuck `leaveTable` calls.

## bomb_pot

**Means:** a Lightning game or table carries a bomb pot. Dan 2026-12-17:
Lightning games have no bomb pots. Critical (key `lightning_bomb_pot:<game>`,
closed by `fn_lightning_alert_close`).

**Queries:**

```sql
SELECT cg.id, cg.name, cg.ruleset_snapshot #>> '{bombs,enabled}' AS bombs
  FROM public.cash_games cg WHERE coalesce(cg.lightning_enabled, false);
SELECT t.id, t.cluster_id, t.bomb_pot_enabled FROM public.tables t
 WHERE t.cluster_id IN (SELECT game_id FROM public.cash_lightning_prime_time)
   AND coalesce(t.bomb_pot_enabled, false) AND NOT coalesce(t.is_deleted, false);
```

**Owner lane:** No-bombs (`claude-lightning-bombs`).

**Fix path:** the guard from `20261218031113` re-stamps a Lightning game's
ruleset without bombs; a table still carrying one was opened by a path that
skipped the projection. Fix that path, never re-add a bomb clock.

## latency_regression

**Means:** a Lightning leg's p95 over the last windows is above its ceiling
(5000 ms) in `lightning_latency_window`. Pooled over everyone, Horses included;
for what people met see `person_experience`.

**Queries:**

```sql
SELECT window_from AT TIME ZONE 'America/Chicago' AS at, cluster_id, legs
  FROM public.lightning_latency_window
 WHERE cluster_id = '563279fc-c09a-48a6-b487-c4f34f289095'
   AND window_from > now() - interval '30 minutes'
 ORDER BY window_from DESC LIMIT 30;
```

**Owner lane:** Horse ramp/taper/wait tuning (`claude-lightning-tune`) for
`idle_to_match`; engine for `fast_fold_to_next_hand` and settlement legs.

**Fix path:** read which leg moved. `idle_to_match` up with a full pool is a
matcher or pool-size problem; up with a thin pool is the fleet. Settlement legs
up together point at the database (`docs/runbooks/seat-operation-latency.md`).

## stranded_anchor_seat

**Means:** a funded seat on a Lightning anchor table has no open pool session
for over 5 minutes: a person (or Horse) sits but is never dealt.

**Queries:** the alert's `context` names the seat and table. Then:

```sql
SELECT ps.* FROM public.lightning_pool_session ps
 WHERE ps.anchor_seat_id = '<seat id from context>' ORDER BY ps.entered_at DESC LIMIT 5;
```

**Owner lane:** Stranded anchor seat (`claude-lightning-anchor`).

**Fix path:** the same invariant refuses a Backup candidate
(`check_lightning_eviction_invariants`, below); fix the seat path that leaves
the anchor without a session, never clear the seat by hand.

## person_experience

**Means:** inside the window, PEOPLE (not Horses) are not getting Lightning:
a person waited over 60 s for a first hand, persons' p95 wait between hands is
over 10 s (10+ hands in 30 minutes), or 2+ persons left within 5 minutes of
joining in the last hour (a game standing down, `lightning_off`, is not
counted). Warning. Raised and closed by `fn_cash_lightning_experience_rollup`
(cron `lightning-experience-rollup-5m`, every 5 minutes at :03, :08, ...);
closes when people are served again or the window ends.

**Queries:**

```sql
SELECT entered_at AT TIME ZONE 'America/Chicago' AS joined, game_id, player_id,
       first_hand_at - entered_at AS to_first_hand, exited_at - entered_at AS stayed,
       exit_reason, hands
  FROM public.cash_lightning_person_session
 WHERE entered_at > now() - interval '2 hours' ORDER BY entered_at DESC LIMIT 50;
SELECT minute AT TIME ZONE 'America/Chicago' AS minute, game_id, hands, seats_dealt,
       person_hands, wagered
  FROM public.cash_lightning_game_minute
 WHERE minute > now() - interval '30 minutes' ORDER BY minute DESC LIMIT 60;
SELECT formed_at AT TIME ZONE 'America/Chicago', game_id, player_id, waited_ms
  FROM public.cash_lightning_person_hand
 WHERE formed_at > now() - interval '30 minutes' ORDER BY formed_at DESC LIMIT 50;
```

**Owner lane:** Lightning ops (`claude-lightning-ops`) owns the measure; the
cause is usually the matcher or seat path (`stranded_anchor_seat`) or the
pool size (`prime_time_floor`).

**Fix path:** a person never dealt with a full pool: look for a stranded
anchor or a reservation that never commits (`lightning_reservation` for that
player). Long waits for one person only: the matcher's fairness for that
seat. Early leaves together with long first waits: the first-hand path.

## evening_rehearsal

**Means:** the 3:17 PM rehearsal of tonight's build failed: main's queued
migrations do not install or prove on a copy of production's schema, or a
Lightning prime-time evening (convert at the floor, fill to target, pass the
in-window floor check, stand down after) fails on that copy. Critical: there
is an hour and three quarters to fix it before 5:00 PM. Raised by
`.github/workflows/lightning-afternoon-rehearsal.yml` through
`fn_lightning_ops_notice('evening_rehearsal', <date>, 'failed', ...)`; the
next passing rehearsal closes it.

**Queries:** the run link is in the alert's `context.detail`. Locally:

```sh
g(){ env -u GH_TOKEN -u GITHUB_TOKEN gh "$@" --repo Smarter-Software-PIQ/Smarter-Poker-Club-Arena; }
g run list --workflow lightning-afternoon-rehearsal.yml --limit 5
g run view <run id> --log-failed | tail -80
```

**Owner lane:** the author of the newest migration on main that the evening
reads (`scripts/ci/lightning-prime-time-evening.mjs` lists the paths); Lightning
ops (`claude-lightning-ops`) runs it down if nobody owns it.

**Fix path:** reproduce with `scripts/dev/rehearse-migration.sh` (the local
steps are in `docs/laws.d/tests-ordinary-migrations-apply-probe-and-prove-before-merge.md`),
fix forward in a migration merged in the 4:10 PM window, and re-run the
rehearsal by hand: `g workflow run lightning-afternoon-rehearsal.yml --ref main`
(a pass closes the alert).

## backup_certification

**Means:** Backup certification refused an engine candidate: the commit status
`backup-engine/certified` on that commit is `failure`. An `error` means the
run tested nothing; it is raised only when no candidate was certified in the
last three hours, and is otherwise printed by the workflow as `unsettled`. That
candidate cannot serve the next engine cycle, so the cycle keeps the current
engine. Critical. Raised within minutes of the refusal by
`.github/workflows/backup-certification-refusal-reaches-the-alerts.yml`
(on every completed Backup Engine run) through
`fn_lightning_ops_notice('backup_certification', <sha>, 'failed', <reason>)`;
the run also fails with the reason as its error annotation. A later certified
candidate closes every open refusal.

**Queries:**

```sh
g api repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/commits/<sha>/statuses \
  --jq '[.[] | select(.context=="backup-engine/certified")][0] | {state, description, target_url, created_at}'
```

**Owner lane:** Engine cutover (`claude-cutover`).

**Fix path:** read the status description and the run it links. The common
refusals:

### eviction invariants refusal

`server/standby/standby-trials.sh check_lightning_eviction_invariants` runs on
the Backup copy after swap and soak and refuses (fail-closed, 10 s bound) when
it finds any of: a stranded Lightning anchor seat (> 5 minutes funded with no
open pool session), a confirmed stalled Hit-and-Run blind-off session, or a
cash seat stuck in `leave_pending` > 5 minutes; `unreadable` also refuses.
On 2026-12-18 a 4:58 PM refusal cost the 7:00 PM cycle and was found only
afterwards. Fix the underlying seat path (owner: `claude-lightning-anchor` for
anchors, the hit-and-run owner for blind-offs), then let the next Backup run
certify; never skip the check.

## Hetzner block

**Means:** Hetzner blocked the servers' public IPs (account suspension,
usually an unpaid or returned invoice): engine.smarter.poker and the Backup are
unreachable from outside and every Lightning game stops. Not a lightning alert:
it pages as `HetznerPublicIpBlocked` (source `hetzner-network-watch`) and
`EngineUnreachableFromOutside`, from the ops Mac's
`com.smarter-poker.hetzner-network-watch` and cron `ca-hetzner-network-watch-1m`.

**Queries:**

```sql
SELECT created_at AT TIME ZONE 'America/Chicago', severity, message
  FROM public.financial_alerts
 WHERE source = 'hetzner-network-watch' AND created_at > now() - interval '1 day'
 ORDER BY created_at DESC LIMIT 20;
```

**Owner lane:** Ops Mac (`claude-opsmac`). Paying the invoice is a money step
only the owner takes.

**Fix path:** do not reboot or re-IP. The invoice is paid at
accounts.hetzner.com; the block lifts and the watch resolves on the first
readable list with nothing blocked. Background:
`docs/changelog/2026-12-18-a-hetzner-suspension-is-paged-in-two-minutes.md`,
`docs/runbooks/engine-down.md`.

## The nightly report

`fn_lightning_prime_time_evening_report(date)` (service role only) returns,
per ruled game: minutes in the window at or above the floor (from the 5-minute
checks), min/avg/max players and tables, persons and what they met (join to
first hand p50/p95/max, waits p50/p95/max, early leaves, never dealt), hands,
hands per hour, wagered (pot) and rake, an hourly breakdown, and the lightning
alerts raised and closed; plus the day's `evening_rehearsal` and
`backup_certification` notices. `NULL` is today in Central.

```sql
SELECT jsonb_pretty(public.fn_lightning_prime_time_evening_report(NULL));
SELECT jsonb_pretty(public.fn_lightning_prime_time_evening_report(date '2026-12-18'));
```
