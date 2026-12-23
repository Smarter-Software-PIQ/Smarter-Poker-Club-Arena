# tests/union-selftest-agrees-with-table-seats-policy.law.test.ts

`public.fn_union_law_selftest()` recognizes a `table_seats` `SELECT` policy that covers same-club union membership (`club_id = public.fn_table_club_id(table_id)` via `fn_can_read_club`), agreeing with the live RLS access rules and raising zero false `UnionLawSelftestFailed` drift incidents.
