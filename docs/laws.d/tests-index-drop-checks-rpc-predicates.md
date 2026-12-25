# tests/index-drop-checks-rpc-predicates.law.test.ts

`public.fn_ca_dispose_superseded_hand_submissions` must always scope `hand_submission_disposals` `receipt_id` lookups by `table_id = p_table_id` (using the primary key) and avoid dynamic temp tables.
