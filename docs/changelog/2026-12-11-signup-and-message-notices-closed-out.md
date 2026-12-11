# Signup and message notices: what broke, why, and how it stays fixed

December 11, 2026.

## What broke

- **Signup notices (from December 3).** The new signup flow auto-joined Kings
  Club without the invite code, so the join skipped the only path that sent the
  inviter's notice. A later attribution repair then marked old members `joined`,
  and the redemption path read that label as proof a notice had already gone
  out. Twelve KingFish notices were never sent.
- **Message notices.** A message committed before its notification was written.
  If that write failed, a retry of the same send returned the saved message and
  skipped the notification for good.

## The two root-cause patterns

1. A notification written outside the transaction of the action that caused it.
2. An unrelated flag (an attribution label, a cached result) treated as proof
   that a notification was delivered.

## How it is fixed

- Joins: one durable receipt per club, member and recipient, written with the
  notification and push intent; a failed write keeps a failed receipt and raises
  an operational alert (`20261210191912`).
- Messages: the seven-argument `fn_send_message_once` commits message,
  notifications and push rows in one transaction; delivery claims only those rows
  (`20261210202312`, World Hub #3902).
- Both native PostgreSQL proofs run in the required accounting shard 8.
- `tests/a-club-join-has-a-notification-receipt.law.test.ts` pins the join rule.

## How the work was handed over

The first agent finished the integration and stopped at a GitHub sign-in prompt
without pushing it. The next agent had to rebuild it from the pushed branches.
`PUBLISHING.md` now requires every finished change to be pushed before any step
that waits on a person.
