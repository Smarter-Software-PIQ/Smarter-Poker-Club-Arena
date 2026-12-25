# The daily audit flags a person whose bets into the Horses take more pots than their price

2026-12-10, PLO lead-18 worker guard-wire.

## What was wrong

From Dec 8 7:34 PM to Dec 10 the top PLO5 player took the pot uncontested with his turn and river bets far
more often than their price needed, and the Horse calls of those bets earned +92.6 +/- 19.9 bb each
(n 102). Every daily instrument pooled bettors, so it went unseen for two days
(docs/horse-root-causes.d/nothing-compared-a-bettors-uncontested-share-with-his-price.md).

## What changed

- Migration 20261211040609: `fn_horse_person_exploit_events` and `fn_horse_person_exploit_cells`
  (read-only, SECURITY INVOKER, service role only): per person and game (cash PLO4/5/6, Hold'em,
  Lightning, NLH tournaments), his last 100 bets into Horses only and his last 24 h, uncontested share vs
  break-even per street and size, flagged at z > 2 with n >= 30, his bet share when checked to, his
  luck-adjusted result, and the Horse calls of his bets per cell. `fn_audit_person_exploit` adds the
  `person_exploit_alarm` finding to the nightly audit (persons as left(md5(id), 10)); the watchdog raises
  one `person_exploit` alert per flagged day; the watch status shows `person_exploit` and
  `person_exploit_flags`.
- `horse-exploit-report.mjs --by person`: the same function on demand.
- `horse-option-guard.mjs` (cheap layer, receipts + ca_hand_facts) and `horse-option-guard-replay.sh` /
  `.py` (the lane tripwire generalised to any option, `--betread-hand-asof`): every option switched ON in
  14 days judged OK / WATCH / ROLLBACK-FLAG by the lane rule, with and without the top person. They only
  report.
- Docs: docs/ops/horse-exploit-alarm-and-option-guard.md.

## Proof

- scripts/ci/test-person-exploit-alarm.py on PostgreSQL 17 (workflow person-exploit-alarm.yml).
- tests/unit/horseExploitAlarmAndOptionGuard.test.ts, tests/the-exploit-alarm-and-option-guard-only-read.law.test.ts.
- On a PostgreSQL 17 copy of the live rows the alarm reproduces the Dec 10 lane alarm exactly (10 flagged
  windows; turn 184 bets 61% vs 46%, river 71 bets 66% vs 42%). The replay layer reproduces the Dec 10
  tripwire exactly on its own replay (34 added calls, +77.5 +/- 20.7).
