# tests/kings-club-payout-hardening-suite.law.test.ts

Locks the KINGS CLUB auto-payout hardening suite in Club Arena:

- Migration `20270102062000_kings_club_payout_retry_expiry_and_preflight.sql` stays classified as non-engine and reads `union_wallets.promo_wallet` (never legacy `unions.promo_wallet`).
- `smarter_private.fn_expire_stale_pending_ad_offers`, `smarter_private.fn_reconcile_verified_signup_bonuses` (failed-award retry + stale expiry), and `public.fn_kings_club_payout_preflight` remain `service_role`-only.
- `scripts/ops/lead-watcher/lead_watcher.py` stays synced with `stalledBreakdown` diagnostics, `KINGS CLUB AUTO-PAYOUT QUEUE RECOVERED` ALL CLEAR notices, proactive preflight warnings (cap >= 80%, pause switches, reconcile cron health), and zero hardcoded secrets.
