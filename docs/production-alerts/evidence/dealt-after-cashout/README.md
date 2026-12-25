# Evidence: dealt-after-cashout

Read from production on December 25, 2026, read-only.

- API log for table 3517278a, 01:36:03 to 01:36:11: `GET table_seats` (full roster) 01:36:08.540, `POST fn_cashout_seat_occupancy` 01:36:08.951, no later roster read before the hand started.
- API log for `fn_ca_resume_hand_submission`: 500 `HAND_SUBMISSION_HANDOFF_STATE_CHANGED` at 01:37:02.250, then no call for this table until the hold ended.
- `smarter_private.hand_submission_disposals`, hand 63349800: disposed 2026-12-25T01:47:07.403866Z.
- `public.hand_history`: last hand before 01:36:04, next hand 01:48:16.850791Z.

Regression test, `aCashedOutStayIsNeverDealtAgain.law.test.ts`: with the two engine guards absent, 4 of 10 cases fail (`expected [ 1, 2, 3 ] to deeply equal [ 1, 2 ]`), at the bank-the-win boundary and at the last check, horse and human alike. With the change, 10 of 10 pass.
