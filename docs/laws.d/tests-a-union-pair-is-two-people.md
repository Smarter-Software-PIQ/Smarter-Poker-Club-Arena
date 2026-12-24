# tests/a-union-pair-is-two-people.law.test.ts

`fn_union_integrity_sweep` counts a co-seating pair only when neither player is a Horse, and finds it from each person's own seats instead of reading all of `table_seats` (20261223021229, alert 376845). A warning that names two people still waits for a person.
