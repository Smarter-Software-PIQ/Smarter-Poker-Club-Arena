# tests/the-double-paid-audit-reads-recent-tournaments-by-index.law.test.ts

The hourly double-paid prize audit keeps idx_tournaments_ended_at and plans every call with its own hours, so it never reads wallet_credit_idempotency, tournament_payouts or tournaments in full, with its answer proved unchanged on native PostgreSQL.
