# A notice an invoice needs can still be cleared from the list

**Seen.** At 5:16 PM Chicago on 2026-12-25 Delete failed twelve times in 34 seconds for a player: `/api/notifications/delete` answered 500, `update or delete on table "notifications" violates foreign key constraint "accounting_invoice_deliveries_notification_id_fkey"`.

**What it cost.** An accounting notice could never be deleted, and Clear All (added 2026-12-24) failed whole for everybody who has one. Accounting notices are held by about 30 people: club owners and agents.

**Why.** The notice is the invoice's proof of delivery, so the foreign key is right to keep it. `dismiss_personal_notifications` deletes up to 100 rows in one statement and did not know that a row can be kept, so one refusal undid the batch.

**Fix.** Migration `20261226024620`. The function still deletes in one statement. When a foreign key refuses, it takes the rows one at a time: those that can go are deleted, and a kept one is read, gets a row in `notification_dismissals`, and leaves its owner's reads through a restrictive policy. The notice itself is not edited, because the invoice checks compare its title, text and data with the invoice.

**Stays fixed.** The function asks the foreign keys, not a list of types, so the next record that keeps a notice is covered. `scripts/ci/test-a-kept-notice-can-be-cleared-postgres.py` runs on every migration pull request; it first shows the old body failing.

**Same migration.** `sms_otp_send_log` refused `voip_blocked`, the outcome the phone check writes when it turns an internet number away. Six such refusals were lost on 2026-12-25; the list now holds the word.
