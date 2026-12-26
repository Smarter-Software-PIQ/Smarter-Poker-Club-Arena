# Reading production by hand

For an agent or person who queries the production database directly (Supabase MCP `execute_sql`, the management API,
psql or the pooler). These reads share one disk with live play. Times are Chicago time.

## The rule

- **From 7:45 to 10:30 PM, do not run a heavy read.** Prepare the query, then run it after 10:30 PM.
- **At any hour:** one read at a time, over a `created_at` or `played_at` range small enough to finish within 5
  seconds. Do not raise `statement_timeout` to make a large read fit; make the range smaller.
- Never scan these without an indexed range: `hand_history`, `ca_horse_decision_records`, `ca_hand_facts`,
  `lightning_hand`, `lightning_hand_player`, `horse_hand_reviews`, `tournament_participant_funding_receipts`. A
  condition such as `hand_id::text ~ '...'` or `voided_at > ...` on `lightning_hand` reads all 5.8 GB.
- A hand export with `COPY` is not cancelled by the guard, because the Backup export uses `COPY`. The rule still
  applies to it.

## What the database does

`smarter_private.fn_ca_bulk_read_gives_way` runs every ten seconds and cancels a direct session's read:

| The statement                                                | When                                | Limit      |
| ------------------------------------------------------------ | ----------------------------------- | ---------- |
| names one of the seven relations                             | 7:45 to 10:30 PM, whatever the disk | 5 seconds  |
| names one of the seven relations                             | any hour, while the disk is starved | 5 seconds  |
| reads `hand_history` or decision records without naming them | any hour, while the disk is starved | 20 seconds |

It never cancels the engine, players, PostgREST, Supabase's own roles, scheduled jobs, a migration, a schema dump,
a session that writes, or `COPY`.

## If your read was cancelled

The error is `canceling statement due to user request`. PostgreSQL does not let the guard change that text, so the
reason and the time to try again are in the record:

```sql
SELECT cancelled_at, message FROM smarter_private.bulk_read_cancels ORDER BY id DESC LIMIT 3;
```

Nothing was lost but the read. Do not send the same statement again before the time in the message.

Law: `tests/a-bulk-history-read-gives-way-when-the-disk-is-starved.law.test.ts`.
