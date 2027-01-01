# Law: every bbj_promo_sweep closure writer registers its reason and stamps bucket split

- Test: `tests/every-bbj-promo-sweep-writer-registers-its-closure-reason.law.test.ts`
- Enforces: Every SQL writer inserting `transaction_type = 'bbj_promo_sweep'` with a `reason` must register that reason in `smarter_private.bbj_promo_part_of_sweep`, and `fn_club_empties_its_bank` must stamp `bbj_main`, `bbj_backup`, and `bbj_promo` in `chip_transactions.metadata`.
