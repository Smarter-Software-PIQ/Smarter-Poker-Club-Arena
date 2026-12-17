# tests/the-bounty-proof-reads-its-unit-once-per-head.law.test.ts

The exact-settled bounty proof (fn_bounty_obligation_has_complete_marker) cost
291 buffer hits and 12.9 ms a call on a warm connection because the planner
pulled its one-row unit subquery up and copied the non-inlinable unit helper
into about twelve places, each planned again every call. 20261217193927 fences
the two subqueries with OFFSET 0 and regenerates the finish proof and the sweep
gate from the new source; its native PostgreSQL 17 proof shows identical
answers on every fixture head and event and 11.37 -> 1.07 unit helper calls per
proof. The law pins that substitution, the CI proof, and that no later
migration puts a helper-calling one-row subquery in a FROM clause without
OFFSET 0.
