# 2026-12-11 SMS backup for undelivered notices, and dead push subscriptions retire in the send path

Lane L6 (delivery channels) of the December 11 notification-hardening swarm.

## What changed

Migration `20261211142733_notice_sms_backup_and_push_receipt_gap.sql` (one
transaction, no foreign key or trigger on any hot table, no cron, no backfill):

- `smarter_private.notice_sms_backups`: one SMS decision per `push_outbox` row,
  ever (`UNIQUE push_outbox_id`). `sending -> sent | failed | unconfirmed`, or
  `declined` with the reason. A row left in `sending` by a crash is never
  retried: Twilio has no idempotency key, so the platform prefers at most one
  text to at least one.
- `public.fn_notice_sms_backup_candidates(rules, wait, max_age, limit)`: read
  only. A notice qualifies when no device could be reached (`skipped
  no_subscription` or `failed`), or when it was sent with a per-device receipt
  (`smarter_private.push_device_receipts`) and no device recorded `displayed`
  within the wait. A sent push with no minted receipt is never a candidate:
  no proof is not proof of absence. A notice read in the bell, an unverified or
  blank phone, an event outside the rules, an amount under the rule's minimum,
  and a recipient holding an FCM app device (which cannot acknowledge) are
  excluded.
- `public.fn_claim_notice_sms_backup(outbox, daily_cap, decline_reason)`: the
  single decision, under a per-recipient advisory lock that makes the daily cap
  exact; re-checks displayed/read at claim time.
- `public.fn_finish_notice_sms_backup(id, status, reason, provider_id)`: once,
  only from `sending`.
- `smarter_private.push_subscription_receipt_gaps` and
  `public.fn_note_push_accepted(sub, threshold, min_span_hours)`: called by the
  sender for every provider-accepted send. A webpush subscription with
  `threshold` accepted sends and `min_span_hours` since its last service-worker
  receipt is retired as `no_receipt_<n>_sends` at that moment.

The sending half lives in World Hub: `src/config/smsBackupNotices.mjs` (the one
reviewed list: invite signups/joins to operators, join requests, chip transfers
of 500+, tournament prizes of 25+; wait 5 minutes, ceiling 60, cap 3 a day),
`src/lib/push/sms-backup.mjs` (consent: verified phone, `sms_enabled` not off,
`mute_all` off, per-type choice, quiet hours with a 22:00-08:00 Chicago default),
run from the existing `pages/api/cron/push-dispatch.js` pass, and
`src/lib/push/receipt-gap.mjs` in both send paths.

## Dependency on the push-proof lane (L2)

Per-device receipts are minted only for events on `fn_mint_push_receipt`'s
allowlist. Until L2 adds these notice events to it, only notices that could not
reach any device (no subscription, or every attempt failed) fall back to SMS; a
sent push of these events is never texted, because nothing proves it was not
shown. No code change is needed here when L2 extends the allowlist.

## Proof

`scripts/ci/test-notice-sms-backup.py` (PostgreSQL 17 in CI through
`.github/workflows/notice-sms-backup.yml`; 18 checks, also run locally on 16).
