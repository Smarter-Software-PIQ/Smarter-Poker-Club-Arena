# tests/bbj-promo-closures-and-gap-decomposition.law.test.ts

Every jackpot pool closure (`union_join`, `welcome_package_reset`, `abandoned_club_closed`, `played_club_closed`) counts toward promo sweeps only for its recorded `bbj_promo` slice via `smarter_private.bbj_promo_part_of_sweep` (unknown closure reasons fail loud in full), club closures stamp `bbj_main`/`bbj_backup`/`bbj_promo`, and `fn_bbj_gap_decomposition` attributes `bbj_promo_sweep` rows per pool rather than subtracting the platform-wide sum from every merged pool.
