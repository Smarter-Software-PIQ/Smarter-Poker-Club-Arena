# tests/a-per-call-visibility-helper-keeps-its-plan.law.test.ts

A messenger or accounting-correction helper that reads a table and is called from PL/pgSQL is never a SQL function Postgres cannot inline (SECURITY DEFINER or a SET clause): such a function plans its query again on every call, and fn_accounting_correction_is_unverified did that once per invoice in the inbox poll, 1.2 ms a call and 14 s of database time for the largest inbox (2026-12-18).
