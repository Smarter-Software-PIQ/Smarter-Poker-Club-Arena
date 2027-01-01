# tests/tournament-bounty-and-freeroll-exit-summary.law.test.ts

Per-transaction `"Promo Chips Received"` notifications are suppressed for `free_buy_funding:*`, `freeroll_win:*`, and `bounty_prize` grants (`public.fn_ca_promo_grant_notice()`); players receive ONE consolidated summary notification after exiting a freeroll or real-chip bounty tournament (`public.trg_ca_notify_tournament_cash()` for cashing finishers and `smarter_private.notify_tournament_exit_bounty_summary()` via `public.trg_ca_pay_tournament_finishers_at_commit()` for out-of-the-money bounty winners).
