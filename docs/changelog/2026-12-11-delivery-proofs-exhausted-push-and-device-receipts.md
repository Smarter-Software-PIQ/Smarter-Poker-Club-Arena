# 2026-12-11 Delivery proofs: an exhausted push is finished by its claimant; join notices and messages carry device receipts

Lane L2 of the notification-hardening swarm. Migration
`20261211142617_an_exhausted_push_is_finished_by_its_claimant_and_join_and_m.sql`;
World Hub PR #3910 carries the matching application changes.

## 1. Every deferred or released push is later sent or reaches an explained terminal state

Read from code (World Hub `pages/api/cron/push-dispatch.js`, `src/lib/push/message-delivery.js`,
`push-enqueue.js`, `operational-push-routing.mjs`, `accounting-delivery.js`,
`tournament-reminder-delivery.js`) and production functions
(`claim_push_outbox_batch`, `requeue_stuck_push_outbox`, `fn_claim_message_push`,
`claim_tournament_reminder_pushes`):

| Path that holds a push back | What picks it up later |
| --- | --- |
| Quiet hours / mute / type off / daily cap (generic) | terminal `skipped` with the gate reason, in the same run |
| Message helper: consent unreadable | released `pending`, attempt returned; next dispatcher claim delivers with the shared gate |
| Message helper: provider failure | `pending` (attempt kept) until 5, then `failed` |
| Dispatcher time budget | `pending`, attempt returned |
| Crashed claimant (any) | `requeue_stuck_push_outbox` after 15 min, then the claim |
| Older than one hour | claimed, then terminal `skipped too_stale_to_deliver` |
| Weekly rakeback quiet hours / cap | released `pending`, attempt returned, re-gated next run (World Hub fix below) |
| Accounting preference read failure | `pending` with `next_attempt_at`, attempt returned |
| Owner operational notice, inbox write failed | `pending operational_inbox_pending`, owned by the operational routing |

Two defects:

- **Stranded at the attempt ceiling.** The claim reads only `attempts < 5`, but
  `requeue_stuck_push_outbox` returns a stale `processing` row to `pending` without
  touching attempts, so a claimant that died on the fifth attempt left the row pending
  for ever: never claimed, never terminal. The claimant (`claim_push_outbox_batch`) now
  finishes any such row first: `failed`, `attempts_exhausted:<last reason>`, the same
  terminal the dispatcher writes after a fifth failed send and the same shape the
  tournament-reminder claimant already uses. No new job; it runs inside the claim the
  dispatcher makes every minute. Operational-inbox rows are left to their owner.
- **A weekly rakeback hold failed the whole run.** The dispatcher deferred it with
  `next_attempt_at`, which the CHECK `accounting_push_deferral_requires_typed_receipt`
  refuses on any non-accounting row; the throw returned 500 and left the batch
  `processing` to burn attempts. Fixed in World Hub (#3910).

Production readback 2026-12-11 14:20 UTC: 0 `pending`, 0 `processing`, 0 `failed`
rows in `push_outbox` (395,022 skipped, 2,761 sent); no `threw:` dispatch run in 60
days. Nothing is stranded today, so nothing needs settling.

## 2. A failed join-notice receipt reaches Production Alerts and its reader

`fn_club_invite_emit_joined`'s failure branch calls `fn_record_operational_alert`
(source `club-invite-notifications`). Production triggers on
`operational_alert_events`: `a00_operational_alert_stamp_destination` (fleet
`target_task_id`), `a0_operational_alert_mirror_classify` (does not list this source,
so the row stays `investigation_status='new'`, the state the fleet triages),
`ca_native_alert_committed` (pending `ca_native_alert_deliveries` row for the native
reader) and `zzz_reliability_intake_insert` (an unclassified firing source becomes an
incident escalated immediately). `scripts/ci/test-recorded-referral-placement.py`
now loads those reader objects verbatim from their migrations and proves the failed
notice lands `new`, addressed to the fleet, with a pending native delivery whose
`fn_ca_read_native_alert` returns the full alert, and that recovery resolves the same
row.

Observed, not changed here: `ca_native_alert_deliveries.read_at` was last set
2026-12-03 15:44 UTC (52,776 of 122,579 read); the fleet has continued triaging by
`investigation_status` since.

## 3. Device display receipts for join notices and messages

`fn_mint_push_receipt` allowed only `reliability_*`, payout and Notice Board events.
It now also allows `club_invite_joined`, `new_message`, `chip_request`,
`waitlist_seat_open` and `invoice_reminder` (signup/verified invite notices are retired
by law, so they are not listed). World Hub's
`isReceiptEvent` matches, and `deliverPushNow` now mints on the immediate path used by
messages and inline sends. The service workers already acknowledge any receipt.
Proven in `scripts/ci/test-push-receipt.py` over the exact production preimages (md5
pinned in the migration guard).
