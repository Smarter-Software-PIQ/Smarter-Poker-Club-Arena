# A player notice that fails keeps a durable receipt

December 11, 2026. Notification producer audit, lane L1.

Five producers that tell a player about money or a prize (tournament cash,
satellite seat, ticket received, ticket taken back, achievement) wrote their
notice in a subtransaction whose failure was swallowed with `RAISE WARNING`.
The payment, award, ticket or unlock committed, and nothing recorded that a
notice was owed; the causing event never fires again, so nothing could retry
it. The ticket take-back also read its kept reason row as proof the holder had
been told, so a replay after a failed notice skipped it for good.

Migration `20261211142826_a_player_notice_that_fails_keeps_a_durable_receipt.sql`:

- gives each of the five notices a stable id
  (`smarter_private.notification_producer_id`) and writes it with
  `ON CONFLICT (id) DO NOTHING`, proving the row exists afterwards;
- on any failure (raised, or a silent drop by a BEFORE trigger) writes a failed
  receipt in `smarter_private.notification_producer_receipts` with the full
  owed notice, in the same transaction as the money, and one Production Alerts
  event (source `notification-producers`, addressed to the fleet);
- adds `public.fn_notification_producer_redeliver(uuid)`, service role only,
  the explicit delivery of one receipt after its cause is fixed. It writes the
  notice once under its original id and resolves only that receipt's alert.
  Nothing schedules it.

The success path is unchanged apart from the stable id. No chip, Diamond, seat
or ticket moves.

Proof: `tests/unit/notificationProducerReceipts.pg.test.ts` (real PostgreSQL,
exact live producer bodies, 11 cases). Full inventory and the ranked remaining
producers: `docs/checkpoints/2026-12-11-notification-producer-audit.md`.
