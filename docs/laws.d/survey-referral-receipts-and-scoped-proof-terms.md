# tests/survey-referral-receipts-and-scoped-proof-terms.law.test.ts

`fn_sp_digest_promo_chips(date)` validates `'Player Survey Referral: 10 Chips'` disbursements against `public.player_survey_referral_chip_awards` (matching `(op_id, referrer_id)` and rejecting duplicate `op_id` payouts) instead of flagging legitimate multi-referee players in `dup_auto`, and both scoped post-deploy proof jobs (`hero-celebration-proof` and `desktop-table-layout-proof`) align `src/components/legal/legalDates.ts` to `$LIVE_SHA` and classify mid-proof forward publishes as superseded non-verdicts.
