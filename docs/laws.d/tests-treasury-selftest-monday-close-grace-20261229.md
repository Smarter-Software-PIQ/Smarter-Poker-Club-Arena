# tests/treasury-selftest-monday-close-grace-20261229.law.test.ts

Enforces the bounded 2-hour Monday active-close grace window in public.fn_union_treasury_selftest() (failing closed immediately on status = 'failed', older unclosed weeks, or >2h past fn_union_accounting_run_at), with isolated PostgreSQL 17 fail-before/pass-after proof.
