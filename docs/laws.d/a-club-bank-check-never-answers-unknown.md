# tests/a-club-bank-check-never-answers-unknown.law.test.ts

fn_can_use_club_bank answers false, never NULL, for a caller with no owner, co-owner or admin role in the club, so `IF NOT fn_can_use_club_bank(...)` refuses a stranger in fn_club_bank_ledger, fn_promo_wallet_ledger and fn_club_money_panel (native proof: tests/sql/club-bank-check-2026-12-11/run.sh).
