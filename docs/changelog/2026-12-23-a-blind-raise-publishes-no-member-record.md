# 2026-12-23 A Blind Raise Publishes No Member Record

## What Players Saw

In a large tournament, hands stopped being saved for about eight seconds when the blinds went up.

## Why It Broke

Raising the blinds rewrites `stakes` on every table of the event while the event's settlement lane is held. The trigger `member_record_table` treats a `stakes` change as news for every seated player, and republished each one's member record, club roster and wallet in the same transaction. Each player also lengthens the transaction's "already sent" lists, so the cost grows with the square of the field.

| Seated players | Before | After |
| -------------- | ------ | ----- |
| 200            | 0.4 s  |       |
| 400            | 1.4 s  |       |
| 802            | 5.5 s  | 2 ms  |

Measured on PostgreSQL 16 with production's functions and three clubs per player.

## The Fix

Migration `20261223021608`: a tournament table whose stakes alone changed publishes nobody. No member record, roster or wallet reads a tournament's stakes. Everything else publishes as before.

## Not Fixed

- A club rename still publishes every member in one transaction, with the same growth.
- `DatabaseRepliesLost` has other causes too. This explains the episodes of 2026-12-22 15:28 and 2026-12-23 02:02 UTC. The others were not traced.

Pinned by `tests/a-blind-raise-publishes-no-member-record.law.test.ts`. Evidence: `docs/production-alerts/evidence/blind-raise-publishes-members/`.
