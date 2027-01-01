# The Lightning clock is planned once (2026-12-25)

**Measured** on production, the evening of December 24 (6 PM to midnight Chicago): `fn_cash_clusters_tick_all_uncapped`
held 1.5 s at the median and ran every 12 seconds, `fn_cash_hourly_table_admissions` 1.8 s, `fn_ca_horse_fleet_metrics`
2.8 s once a minute.

**Why.** Postgres plans every query of a `LANGUAGE sql` function again on every call that comes from inside another
function. The Lightning clock (`fn_lightning_prime_time_state`) is one long query: about 11 ms to plan, well under 1 ms to
run. "Does a person want this game" asked it three times (57 ms). Asking whether each of 158 tables may seat a Horse cost
3.3 s. The fleet reading asked the shared fee plan about every fee of every running event, then dropped the ones already
captured, which was all of them.

**Fix** (`20261225162410`). The clock and the seven functions around it are `plpgsql` with the same query and keep their
plan. The fleet reading looks at the capture mark first.

**Proof.** `scripts/ci/test-lightning-clock-is-planned-once.py` runs the old bodies and the new over the same rows: the
answers are identical (3,901 different ones for the clock, across both daylight-saving nights), 8 to 11 times faster, and the
fleet reading 1,856 ms to 10 ms. `tests/the-lightning-clock-is-planned-once.law.test.ts` keeps the next rewrite `plpgsql`.

**What this is not.** The two largest bursts of lost database replies on December 24 (1:10 PM and 11:36 PM) were not the
database: it answered in 2 to 20 ms while the gateway in front of it held requests for up to 38 s, for every host at once.
