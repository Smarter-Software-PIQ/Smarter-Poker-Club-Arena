# Runbook: Horse Brain Phase 15 policy-ledger alarms

Rules: `infra/monitoring/alert-rules.yml`, group `horse-brain-phase15`. Series:
`poker_horse_policy_decisions_total{variant,outcome}` and
`poker_horse_reference_agreement_total{variant,format,agreement}`, counted once per validated
live FAST decision by `server/src/engine/HorsePolicyLedgerObserver.ts` on the engine main
thread. The daily report of the same counters is `horse_reference_agreement_daily`
(`SELECT * FROM ca_horse_reference_agreement(14)` as service role).

All six rules are `severity: warning`. None of them means a seat is stuck: every decision
they count was made and executed; they say the brain's policy ledger looks different from
its measured normal.

## HorseBrainPolicyLedgerSilent

Horses act (more than 30 a minute) but no FAST decision reached the ledger for 10 minutes.

1. `curl -s https://engine.smarter.poker/health` and read `liveHorseDecision`: `phase`,
   `completedJobs` (moving?), `lastError`.
2. `poker_horse_decision_fallbacks_total`: if every action is a check/fold fallback,
   `HorseDecisionFallbacks` owns the incident.
3. Otherwise the main-thread observer or the result path stopped counting. Read the engine
   log for `horse decision worker returned invalid policy receipt` and for errors around
   `observeHorsePolicyDecision`.

## HorseBrainDecisionRefused

The live client refused a Horse decision whose receipt did not fit the public state, and the seat took the legal
check or fold. The correct count is 0 (none recorded from 2026-12-08 to 2026-12-28).

1. `curl -s https://engine.smarter.poker/health` and read `liveHorseDecision`: `recoverableRequestErrors` and
   `lastRecoverableRequestError`, which names the check (`route_gate`, `attribution_missing`, `reference_shape`).
2. Which Horse option was switched on or put in shadow last? Switch it off first, then find out why its decisions do
   not pass (`server/src/engine/everyPreflopOptionPassesTheRouteGates.law.test.ts` runs every declared preflop option
   through the same checks once it is on main).
3. No option changed: a release did. Compare the refusals before and after its boot.

## HorseBrainSolverStoreEmpty

A READY horse worker has held 0 rows of a solver store for 5 minutes (complete: 240 push/fold charts; about 7,700
open-node cells on 2026-12-28). Its Horses decide by the older rules where the store would answer.

1. `curl -s https://engine.smarter.poker/health` and read `liveHorseDecision.workers[].solverStores` and
   `solverPolicyArtifact.charts.lastError`.
2. While the store is empty the loader tries again: the charts every 30 seconds, the open-node cells after 60 seconds,
   doubling to 5 minutes. Still 0 after 5 minutes means the read itself fails: a timeout, or the chart table is not the complete 240 rows (`assertCompleteGtoChartCorpus` refuses a partial set).
3. Fix the read or the rows. The next retry loads them; no restart is needed.

## HorseBrainVariantSilent

One variant decided more than 5 times a minute for an hour, then not at all for 15 minutes.
First check whether its tables simply closed (lobby, `poker_dealable_tables`, the variant's
tournaments finished). If tables of that variant are dealing, its decisions are failing
before the ledger: read the engine log for that variant's worker errors.

## HorseBrainOutsideDomainSurge / HorseBrainPolicyUnavailableSurge

The variant's registered pack refused (out of domain) or could not compute (unavailable)
far more of this hour's decisions than ever measured (out of domain max 18% a day, 20% per 5
minutes; unavailable max 0.75% a day, 1.9% per 5 minutes). Those decisions were made by the
same full brain as every other decision, without the pack's own additions, so play continued.

What the out-of-domain count does NOT include (2026-12-27): an Omaha decision the pack refused
for depth (the Horse and the deepest opponent both over 250 big blinds) or for an ante over one
big blind, at a table dealt more than two seats. A pack can only change a decision at a table
dealt exactly two seats (the heads-up button open and position bet), so at a fuller table the
refusal is a label and the decision is the same one. The live counter records it as
`outcome="reference"` (`classifyHorsePolicyDecision`, pinned by
`aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts`). Counted as outside it was 12-45%
of PLO4/PLO6 cash decisions a day and fired this alert 41 times in the week to 2026-12-27 on
ordinary play. The daily table `horse_brain_telemetry` (`phase15_policy_<variant>_outside_domain`)
still holds the pack's raw answer, so it reads far higher than the live counter: read the alert's
share from Prometheus, and the reasons from `phase10_reason_*` / `phase11_<variant>_reason_*`.

- Out of domain: compare what is being dealt (two-seat tables playing over 250 big blinds deep,
  seat counts over the pack's, antes, spins) with the pack's domain. The reason is on each decision's
  `policyOwnership.reason` in the private journal.
- Unavailable: the pack's sampler failed or its evidence was missing (or an input was
  refused). Read `policyOwnership.reason` on the decisions in the private journal and the
  serving release's changes to the pack's sampler and evidence inputs. The packs'
  wall-clock work budget is retired by the 2026-10-16 policy bundle (separate branch); a
  `work_budget` reason can only come from a release that predates it.

## HorseBrainPolicyUnregistered / HorseBrainPolicyGraphUnrecorded

Both have a measured baseline of zero and fire above 5 in 15 minutes. A decision without a
registered policy owner, or without its sealed eight-node policy graph, is a code fault in
the release that is serving. A shadow-only receipt the client dropped for a failed binding
is counted as `outcome="shadow_receipt_dropped"` (with
`phaseN_shadow_receipt_binding_dropped` in the daily telemetry), not as unregistered:
read the variant label (`other` is a variant the registry does not know) and the release's
changes to `HorseLogic`, `HorsePolicyRegistry` and `HorsePolicyGraph`.

## Thresholds

Each rule carries its measurement in a comment. The series are new as of 2026-10-16; the
thresholds were derived from the same counts in `horse_brain_telemetry` (eight days), a
read-only copy of the private decision journal, and 7 days of
`poker_actions_fleet_total{audience="horse"}`. Re-derive them from the new series once they
hold a week.
