# The Bounty Proof Reads Its Unit Once Per Head

Lane rebuy-helpers, December 17, 2026. Migration 20261217193927.

## What Was Reported

The tournament rebuy money function (process_tournament_rebuy) averages 1.2 s and about 40,000 database pages a call (pg_stat_statements since December 13: 35,912 calls, mean 1,201 ms, 40,126 pages). An earlier read found that small helper functions on its path cost 300 to 550 pages a call against about 20 pages of real rows, and suspected that the database plans them again on every call. It also asked whether the promo fee recalculation can leave the tournament lock, and whether longer lived pooled connections would help.

## What Was Measured (Production, Read Only)

Settings: PostgreSQL 17.6, plan_cache_mode auto, track_planning off, track_functions none, jit off.

**The re-planning theory is refuted for the plpgsql helpers.** A plpgsql function keeps its plans for the life of the connection. fn_ca_latest_committed_knockout_candidate costs 1,593 pages and 14.8 ms on the first call in a connection and 23 pages and 0.36 ms on every call after it; fn_ca_tournament_unit_cents 1,764 pages cold and 23 warm. The 300 to 550 page figures were first calls on fresh connections.

**It is confirmed, narrowly, for SQL helpers with a SET clause.** A LANGUAGE sql function with a SET clause or SECURITY DEFINER is never inlined in PostgreSQL 17, and its query is parsed and planned again for every new execution. Eighteen such helpers sit on the rebuy call graph. For seventeen of them the cost is small (fn_ca_tournament_unit_cents planned again costs about 23 pages). One is a real defect:

fn_bounty_obligation_has_complete_marker costs 291 pages and 12.9 ms a call on a warm connection for two to six indexed rows. EXPLAIN VERBOSE of the prepared body shows why: the planner pulls the one-row subquery `CROSS JOIN (SELECT public.fn_ca_tournament_unit_cents(o.tournament_id) AS unit) u` and the subquery `expected` up into the anti-join over tournament_bounties, which copies the unit helper into about twelve places and fn_ca_unit_floor_cents into about twelve more. Each copy is a non-inlinable SQL function, so each is initialised and planned again on every execution, and each copy of the unit helper reads tournaments and clubs. With the two subqueries fenced by OFFSET 0 the same prepared body costs 39 pages and 0.8 ms instead of 303 pages and 6.0 ms.

The marker runs on every bounty money path: twice in process_tournament_rebuy, once in fn_ca_settle_bounty_rebuy_generation_v1, once per own knockout in fn_ca_promo_retire_busted_entry (up to 11 in the running PKO event 7558682b), and in the elimination claim, the award and ledger acknowledgements, collect and the sweep. A bounty event rebuy therefore spent about 40 to 180 ms in it, inside the tournament lock that eliminations wait on.

**Pooled connection lifetime.** Every PostgREST connection is replaced every ten minutes by cron job 477 (postgrest-pool-renew-10m, 20261004004616), which sends NOTIFY pgrst 'reload schema' at :02, :12, :22 and so on. PostgREST then rebuilds its 40 connection pool and reloads its schema cache (2,269 relations and 5,548 functions, 1.7 to 4.5 s per load in its logs); 39 of 40 PostgREST backends at 1:22 PM Chicago time had started at that exact renewal. Rebuy timings from the API edge log, December 16 2:00 PM to December 17 1:40 PM Chicago time (7,889 rebuys), by time since the last renewal:

| Since renewal | Rebuys | Mean | Median | 90th percentile |
| --- | --- | --- | --- | --- |
| 0 to 15 s | 174 | 1,729 ms | 1,420 ms | 3,566 ms |
| 15 to 30 s | 166 | 1,617 ms | 916 ms | 3,550 ms |
| 30 to 60 s | 366 | 1,204 ms | 677 ms | 2,481 ms |
| 1 to 2 min | 1,289 | 1,073 ms | 570 ms | 2,565 ms |
| 2 to 5 min | 2,785 | 1,072 ms | 639 ms | 2,465 ms |
| 5 to 10 min | 3,201 | 1,310 ms | 751 ms | 3,029 ms |

The renewal costs the rebuys in its first minute (9 percent of rebuys) about 0.1 to 0.8 s each, roughly 30 ms averaged over all rebuys, under 3 percent of the mean. It is real but not where most of the 1.2 s goes.

## What Changed

20261217193927 adds two OFFSET 0 clauses to fn_bounty_obligation_has_complete_marker and nothing else. OFFSET 0 returns every row unchanged; it only stops the pull-up, so the unit is read once per head and each expected share once per claimant. fn_tournament_has_unsettled_bounties and fn_tournament_has_pending_bounty_work hold compiled copies of the marker's proof and pin its hash; both are regenerated in the same transaction by the exact transformation that made them (20261116231027 and 20261119002007) and re-pinned to the new hash. The file refuses unless all three functions are byte for byte production's current definitions, checks that owner, ACL, volatility, security and settings did not move, and checks that no copy of the old hash or the unfenced proof is left. No table, row or index is touched.

## Proof Of Equal Results

scripts/ci/test-bounty-proof-reads-its-unit-once.py (PostgreSQL 17 in the required Promo play-through workflow; also run on PostgreSQL 16 locally) installs the three functions from the production bootstrap dump and asserts their hashes equal production's. It builds 1,344 heads in 1,298 events: regular and PKO at the chip and Diamond units, one to four claimants, seven head sizes including heads that split to zero, each exact and with a cent off, a PKO half off, a missing row, an outsider, an extra row, a moved split, a pending obligation and stale drift; mystery chests at both cuts, unpaid, mis-cut, outsider, revealed, re-bound, open award and extra zero recipient; and two events holding many heads. Every marker, finish proof and sweep gate answer is identical before and after; no row of any table changes; an injected failure at the third rewrite leaves all three functions at their production preimage; a replay refuses; the finish proof still refuses a drifted marker and the sweep gate still falls back to the marker itself with the same answers. Unit helper calls per marker call: 11.37 before, 1.07 after.

## What Was Not Changed, And Why

**The promo fee recalculation stays inside the tournament lock.** The grant closes inside the purchase, under the lock (fn_ca_promo_retire_busted_entry spends the bust's principal lots and closes a grant that reaches zero), and the recalculation that follows reads that closed state; moving it out would let a concurrent rebuy or a grant closing at the same moment read fee state that does not yet include the other purchase. The part that can move without changing an outcome was already moved by 20261119 (fn_ca_promo_fee_state_ensure before the lane for open-grant holders). Equal money outcomes for the remainder cannot be proven, so it is not moved. Its cost is the fee history read, which PR 13578 (another lane) fixes with covering indexes.

**No connection setting was changed.** Job 477 exists to bound PostgREST connection memory after the October 3 2026 out-of-memory stops, and Supabase does not expose db-pool-max-lifetime through its Management API. Recommendation: keep the ten minute renewal. Lengthening it would save at most about 30 ms per rebuy on average and would bring back the memory growth it was added to stop. If Supabase later exposes a pool lifetime setting, a staggered per-connection lifetime (each connection renewed on its own clock instead of all 40 at once) would remove the first-minute spike without the memory risk.

## Hardening

tests/the-bounty-proof-reads-its-unit-once-per-head.law.test.ts pins the substitution (preimage hashes, the two fences, both compiled copies regenerated by their original transformation, one transaction, grants), that the equal-results proof runs on PostgreSQL 17 in CI, and that no later migration puts a one-row subquery calling a public helper function in a FROM clause without OFFSET 0. Registered in docs/laws.d/the-bounty-proof-reads-its-unit-once-per-head.md.

## Not Verified

The per-rebuy effect in production is measured on the function bodies, not yet on live rebuys: it will be read from pg_stat_statements and the edge log after installation, and has not been seen at the 7 to 11 PM Chicago evening peak. About 58 older migration sites use the same one-row helper subquery shape; the ones that are still installed and on hot paths were not surveyed here.
