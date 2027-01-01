# tests/every-bbj-promo-sweep-writer-registers-its-closure-reason.law.test.ts

Every migration or SQL writer that inserts `transaction_type = 'bbj_promo_sweep'` must register its closure `reason` in `smarter_private.bbj_promo_part_of_sweep` and stamp `bbj_main`/`bbj_backup`/`bbj_promo` in `metadata` so `fn_bbj_promo_bank_check` never drifts.
