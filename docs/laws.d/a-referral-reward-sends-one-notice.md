# tests/a-referral-reward-sends-one-notice.law.test.ts

A payment that records a play-through grant sends one notice: any function that calls `fn_promo_disburse` and also writes a notification must name the payment to the grant notice first and write its own only when that one was not sent. The referral notice names the friend, and neither a name nor a notice decides whether the chips move (2026-12-24, migration 20261224235214).
