# A Stale Tournament Gauge Never Pages

Date: 2026-12-31

## What Was Wrong

The engine reads tournament counts from the database once a minute. When a
read fails it keeps the last good numbers, and a separate gauge says how old
they are. Six alert rules read those kept numbers without checking their age.

If a count was 1 when the reads began to fail, the rule kept paging about a
tournament that had since started, finished or been paid. This was found in
the audit after a finished tournament, PLO4 Heads-Up 2, was paged as frozen.

## What Changed

These rules now fire only while the snapshot is less than 600 seconds old:

- `TournamentNeverStarted`
- `TournamentStuckCompleting`
- `TournamentSeatlessPhantoms`
- `TournamentCompletedUnpaid`
- `SettlementLaneConvoy`
- `HorseTournamentsOverdue` (in `alert-rules.yml`, same count, same gap)

Thresholds, wait times and severities are unchanged. 600 seconds is where
`TournamentMetricsStale` and `HorseFleetMetricsStale` begin, so when these
rules go quiet for age, another alert says why.

The `MttStartedLate` summary said every counted event "dealt their first hand"
late. The count also includes events still waiting for a first hand. The
summary now covers both.

## How It Is Kept From Coming Back

- `tests/monitoring/stale-tournament-gauge-never-pages.test.yml` runs the real
  rules in CI: a fresh count fires, a stale count does not, and a count that
  goes stale while firing stops.
- `server/src/services/tournamentsAreObservable.law.test.ts` reads every rule
  file in `infra/monitoring`. Any rule that reads a gauge either collector
  keeps across a failed read must carry the age check, or CI fails. The list of
  gauges is taken from the collectors themselves, so a new gauge is covered
  when it is added.

## Not Yet Live

The rules reach Prometheus only when the monitoring deploy runs after merge.
