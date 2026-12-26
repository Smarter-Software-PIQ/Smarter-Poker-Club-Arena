# Money tripwire

`public.fn_ca_money_tripwire(p_at, p_dry_run)` (migration
`20261211213707_a_money_drain_trips_the_wire_while_it_happens.sql`) asks, every
five minutes, whether chips are leaving the house or piling onto one account
faster than this platform has ever moved them. Every reconciliation that
already exists compares balances with the journal after the fact; a drain
through a working money function is journaled honestly and balances in all of
them. This is the alarm while it is happening.

## The four signals

All four read `public.chip_ledger` through a `created_at` range on
`idx_chip_ledger_created_at`. Holder wallets are `player_wallet`,
`agent_wallet` and `promo_wallet`. The house is `club_treasury`, `union_bank`,
`union_wallet`, `club_wallet`, `system_mint`, `issuance_reserve`, `bbj_pool`,
`insurance_bank`, `spin_reserve`, `credit_facility` and `leaderboard_round`.

| Signal             | What trips it                                                                                                                                                                                                                                                            | Tier           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| `account_credit`   | One holder account's NET inflow over 24 hours (every leg in minus every leg out, play included) is above greatest(floor, multiplier x p99.9) for its kind. An owner stocking an agent from a house bank is not the agent's inflow (it is counted in `platform_outflow`). | alert          |
| `fan_in`           | At least 8 distinct accounts moved legs of at most 1,000 wallet-to-wallet onto one account inside 60 minutes, at least 100 chips in all.                                                                                                                                 | alert          |
| `platform_outflow` | House to holder wallets inside 60 minutes above the warn tier (alert) or the freeze tier (alert and emergency freeze).                                                                                                                                                   | alert / freeze |
| `replay`           | The same (from, to, category, amount) leg at least 5 times inside 10 minutes, at least 500 chips in all, outside the felt, prize pools and escrow.                                                                                                                       | alert          |

A club bank topping up its horses (`club_treasury` to `player_wallet`, category
`horse_funding`) counts toward the alert tier and never toward the freeze tier
(20261223231017). On 2026-12-23 one 2,355,159.70 chip batch froze the platform
for 43 minutes. The same label on any other route counts toward both tiers.
`evidence.horse_funding_total` says how much of the outflow it was. Since
20261224172057 `fn_seed_horses_to_floor` pays in batches of at most 50 Horses and
75,000 chips, 900,000 chips an hour across every club, so a top-up stays under
the alert line. Its call plans the amounts; `ca-horse-top-up-batches` pays the
rest every five minutes. `smarter_private.horse_top_up_runs` says what is still
owed and what a waiting top-up is waiting for.

Table cash-outs return a player's own stack (`table_stack` to `player_wallet`)
and cashier cash-outs move player to agent through escrow; neither is house
outflow. Both are still in each account's net for `account_credit`.

## Thresholds, and where they came from

Read from production on 2026-12-11 (about 21:20 UTC) through the Supabase MCP
`execute_sql` (the agents' documented read path, docs/security/AGENT-ACCESS.md):
read-only transactions, aggregates only, 20 to 45 second statement timeouts,
30 days back. No row, name or id left the database.

| Measured                                                                                        | Value                                                                                               | Setting                                           |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| player_wallet: each account's highest rolling 24 h net inflow, 1,207 accounts                   | p99 7,684.03, p99.9 16,105.50, max 17,196.72                                                        | greatest(20,000, 1.5 x 16,105.50) = 24,158.25     |
| agent_wallet, owner club-bank funding excluded, 30 accounts                                     | max 10,185.00 (624,049.86 with the Monday rakeback funding)                                         | greatest(20,000, 1.5 x 10,185) = 20,000           |
| promo_wallet, 15 accounts                                                                       | max 25,440.00                                                                                       | floor 50,000                                      |
| distinct wallet-to-wallet senders (legs up to 1,000) onto one account in any rolling 60 minutes | max 3                                                                                               | 8                                                 |
| house to holder outflow per clock hour, 274 hours with any                                      | p50 4.28, p99 376,674.58, p99.9 = max 627,017.92                                                    | warn greatest(1,000,000, 1.5 x p99.9) = 1,000,000 |
| the same, rolling 60 minutes at every leg                                                       | max 627,024.05                                                                                      | freeze greatest(2,000,000, 3 x p99.9) = 2,000,000 |
| identical non-play legs per 10 minutes                                                          | plinko up to 93 repeats but 75 chips; anything else at most 3 repeats; largest repeated total 2,500 | 5 repeats AND 500 chips                           |

With these values none of the four signals would have fired in the 30 days
measured. The calendar-day reading first used for accounts was wrong and is
recorded here so nobody repeats it: the Monday rakeback puts 358,005.30 into
one agent at 14:20 UTC and pays it out by 16:28, so a calendar day nets to
nothing while a rolling window sees it for two hours. That is why owner funding
of agents is excluded from `account_credit`.

Every value is one row of `smarter_private.ca_money_tripwire_settings`
(`key`, `value`, `evidence`). Tune with an UPDATE and write the measurement in
`evidence`; never a migration.

## On a hit

- One row in `smarter_private.ca_money_tripwire_incidents` per episode
  (signal + subject). A repeat while it fires only moves `last_seen_at`,
  `observed` and `peak`. The first run that no longer sees it resolves it.
- One Production Alerts event per episode (and one more if a warn-tier outflow
  grows into the freeze tier): source `money-tripwire`, alertname
  `MoneyTripwireAccountCredit` / `MoneyTripwireFanIn` /
  `MoneyTripwirePlatformOutflow` / `MoneyTripwireReplay`, severity `warning`,
  addressed to the fleet. The reliability controller files it as a
  `money_integrity` incident for the agent lanes. `fn_ca_owner_page_kind` maps
  nothing from this source and the severity is never `critical`, so it never
  reaches the owner's phone or the owner's daily money summary.
- Every run is a row in `smarter_private.ca_money_tripwire_runs`.

## The 24 hour line

`outflow_day` adds up the same house-to-holder chips over 24 hours, without
top-ups paid to Horses. Above `outflow_day_warn_floor` (1,500,000) it raises one
fleet alert for the agents. It never freezes and never messages the owner. The largest 24 hours in
the 35 days to 2026-12-25 was 474,417 chips, a rakeback Monday. Without this line
a drain of 900,000 chips an hour raised nothing.

## The automatic emergency freeze

Only `platform_outflow` at its freeze tier calls
`public.fn_ca_emergency_money_freeze_open` (20261211141935, PR #13188) with a
machine reason: `money-tripwire automatic freeze: <chips> chips left the house
for holder wallets in 60 minutes, above the freeze threshold <threshold>
(signal platform_outflow, tripwire incident <id>, run <id>)`.

- `auto_freeze_enabled` is installed as 1. One statement switches it off and
  keeps the alert:
  `UPDATE smarter_private.ca_money_tripwire_settings SET value = 0, evidence = '<why>' WHERE key = 'auto_freeze_enabled';`
- At most one automatic trip per incident (unique). There is no cooldown since 20261226034839. When a person clears a freeze the alarm caused, the next run closes
  its incident, and outflow is counted from the moment the alarm tripped. The chips that
  person was shown never freeze twice; the next 2,000,000 do, the same day if need be,
  chips that left during the freeze included.
- The freeze row itself tells the owner account (`profiles.role = 'god'`), every
  senior platform recipient and the owner's Messenger: once when it opens, once
  when it ends, linking to `/hub/club-arena/money-freeze`. A delivery that fails
  never costs the freeze and is repeated by the next run
  (`smarter_private.ca_money_owner_notices` holds one row per delivery).
- The trip keeps the evidence as the alarm saw it
  (`ca_money_tripwire_freeze_trips.evidence`), and that is what the owner reads.
- A freeze stops chip moves by players, clubs and agents. The service role still
  writes, so hands in progress and the engine's settlement continue
  (docs/security/INCIDENT-RUNBOOK.md, step A, "Limit").
- The tripwire never clears a freeze. A person does, with
  `fn_ca_emergency_money_freeze_clear('<reason>')`
  (docs/security/INCIDENT-RUNBOOK.md, step A), or from Financial Admin, Money
  Freeze (`/money-freeze`). That screen reads
  `fn_ca_emergency_money_freeze_evidence()`: the amount, the line it crossed, the
  top categories, the routes, how many accounts were paid and whether at least 95
  percent of it is a registered routine. The reading is the owner's alone and
  clears nothing.
- An already-open freeze (an owner opened it) is reused, never opened again.
- `account_credit`, `fan_in` and `replay` never freeze anything.

Humans and Horses are the same here (CLAUDE.md 10.5): a Horse and a person
drained the same way read the same. `is_horse` is read for one thing only, to
recognise the fleet's own funding (20261225162755): a `horse_funding` leg from
the club bank is left out of the freeze when the wallet it pays belongs to a
Horse. The label alone never exempts anything. Paid to people, it counts toward
the freeze, and the evidence says so (`to_horses`).

## Where it runs and what it costs

pg_cron job `ca-money-tripwire-5m`, schedule `1-59/5 * * * *` (:01, :06, ...),
command `SET statement_timeout = '10s'; SELECT (public.fn_ca_money_tripwire())::text;`.
Inside: `lock_timeout 1s`, `pg_try_advisory_xact_lock` so two runs never
overlap, reads only plus inserts into its own tables and the alert inbox; no
hot table is locked and nothing is written to a money table. No DDL, so the
:50-:03 break window does not apply to the run.

Measured with `EXPLAIN (ANALYZE, BUFFERS)` through `auto_explain` on the native
fixture (1,121,903 legs, about 140,000 a day; production holds about 40,000 a
day): one run over a full 24-hour window takes 140 to 200 ms. The 24-hour
account read is a parallel bitmap scan of `idx_chip_ledger_created_at` over
139,006 legs (184 ms cold, 20,235 buffers); the 60-minute and 10-minute reads
take 0.3 to 4.4 ms. Every sort is in memory.

## Changing the rule: the replay gate

A migration that replaces `fn_ca_money_tripwire` must run

```sql
PERFORM public.fn_ca_money_tripwire_replay_gate(0);
```

after the replacement and before `COMMIT` (20261224171347;
`tests/the-money-tripwire-replays-its-history.law.test.ts` refuses the pull
request otherwise). The gate runs the NEW rule, dry, over the real ledger: this
minute, then each moment of the last 30 days at which the alarm really tripped,
the largest first. It starts no moment after two seconds and answers how many it
did not read, because a moment read from a cold disk took up to 6.2 seconds
(2026-12-25). It writes nothing and names no account. If the rule would have
frozen, it raises
`MONEY_TRIPWIRE_REPLAY_WOULD_FREEZE` and the whole migration rolls back. If a
real drain is in those 30 days, pass the number of freezes expected and say why
in the migration.

After the install, run the full replay by itself, never inside a migration:
`SELECT public.fn_ca_money_tripwire_replay();` It ranks the last 30 days and
reads the eight busiest hours for chips leaving the house, one moment per clock
hour, and one full 24-hour reading every fifth day.

Read on 2026-12-24 by running the installed rule every hour from 2026-11-24
(721 dry runs, none skipped): one alert, `platform_outflow` at 2026-12-23 18:00
UTC for 2,355,189.82 chips, and no freeze. The largest hour without Horse
top-ups was 376,674.58.

## Proof

`bash tests/sql/money-tripwire-2026-12-11/run.sh` (PostgreSQL 17, never
production) (`SEED=0`, about ten seconds, is what CI runs): the migration refuses to install without 20261211141935, then 27
cases run before (26 fail: the function does not exist) and after (all pass):
168 hourly dry runs across seven days of normal traffic with every legitimate
extreme report nothing; each drain pattern trips its own signal once; the
freeze opens once, as the database actor, with the machine reason, survives
three runs as one freeze, does not reopen after a person clears it, does not
reopen for a second episode inside the cooldown, reuses an owner's open freeze,
and is never touched by the per-account signals; one row switches it off; a
Horse and a person drained the same way read the same.

`cases-replay.sql` proves the gate and the evidence on a copy of its own: the
2026-12-23 burst (660 Horses, 2.35 million) alerts and does not freeze, a rule
that would have frozen it cannot install, and a real drain of 2.5 million still
freezes. run.sh installs every later migration that replaces the tripwire
without being told its name. The batches are proven by
`scripts/ci/test-horse-top-up-batches-postgres.py` under production's own money
guards.
