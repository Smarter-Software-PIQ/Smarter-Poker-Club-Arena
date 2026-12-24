# Multi-Flight Steps 3 And 5: The Later-Flight Door And The Guarantee Waits

**What this adds.** `20261217173915` (ordinary, function bodies only) and
`20261217174003` (daily window: one trigger on the funding receipts).

- A later flight takes entries only while the row is BAGGED and that flight is
  `registering`. The human core, the human maintenance gate and the horse core
  answered `registration_closed` for BAGGED (production bodies
  `4995e7a5...` line 62, `4aaaba86...`, `de292d67...` line 51); each gains
  `AND NOT fn_flight_registration_open(t)` and nothing else. The bagged custody
  fence (`02458a7d...`) admits a fresh `registered` roster insert in that window
  only.
- Every entry and re-entry receipt writes its membership in the same transaction
  (every door, horses identical). A player holding a live entry, or a qualifier,
  is refused and nothing is charged; there is no entry into the merge day.
- `fn_ca_guarantee_entry_period_ended` and `fn_close_tournament_entry_window`
  keep the pool open (`later_flight_pending`) while a later flight is pending,
  so the combined pool is finalized, its paid places fixed and the guarantee
  evaluated once, at the last flight's close.

**Why it broke as designed.** Admitting a later-flight entry while another flight
runs would put a `registered` row on the roster that the engine's late seating,
the launch roster and the bag treat as part of the running flight
(MULTI-DAY-DESIGN.md 12.5). Sequential flights make the BAGGED gap exact.

**Hardening.** `tests/a-later-flight-entry-is-funded-and-counted-once.law.test.ts`;
the harness loads the six production bodies captured 2026-12-17
(`scripts/ci/fixtures/multi-flight-door/production-preimages.json`, md5-checked),
proves drift is refused with nothing changed, that each body differs from
production by exactly its one replacement, that every other event answers exactly
as before, and runs the whole 1A/1B/merge scenario through funding receipts.
