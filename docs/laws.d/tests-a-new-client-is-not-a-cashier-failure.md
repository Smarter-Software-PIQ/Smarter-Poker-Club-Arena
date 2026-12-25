# tests/a-new-client-is-not-a-cashier-failure.law.test.ts

When a new client is published while the scoped cashier proof runs, the read-only cases run again on that client. A
case that fails on an unchanged client is never retried, and three interrupted attempts give no verdict.
