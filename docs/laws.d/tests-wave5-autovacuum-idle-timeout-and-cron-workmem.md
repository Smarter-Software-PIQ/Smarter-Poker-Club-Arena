# tests/wave5-autovacuum-idle-timeout-and-cron-workmem.law.test.ts

High-churn bloated tables retain aggressive autovacuum reloptions, browser roles (`authenticated`/`anon`) retain `idle_in_transaction_session_timeout`, and serialized heavy crons retain scoped `work_mem = '64MB'`.
