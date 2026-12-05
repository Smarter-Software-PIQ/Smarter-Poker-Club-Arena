# Engine-only change feeds leave Realtime's WAL poller (2026-12-05)

Supabase cost programme, round 2, lane `realtime-offload`.

## What was being paid for

Realtime `postgres_changes` is delivered by `realtime.list_changes()`: wal2json
decodes the WAL and `realtime.apply_rls()` runs once per published change. From
`pg_stat_statements` (reset 2026-10-04 00:09 UTC), read 2026-12-05 18:51 UTC:

| metric | value |
| --- | --- |
| calls | 16,659,523 |
| total time | 618.9 h (~40% of a core nonstop) |
| mean | 133.7 ms |

A 3 min 12 s sample the same day: 134 calls a minute at 81 ms (10.9 s of DB time
per minute). Published-table changes in that sample, per minute:
`cash_cluster_events` ~4,700 (3,000 of them the retention prune's deletes,
`ca-cash-cluster-events-retention`, ~7 more days of backlog), then
`tournament_manager_wakes` ~60, `club_members` ~40, `tournament_bounty_obligations`
~30, everything else ~25. Since October 4: 104.8M of the ~116M published changes
were `cash_cluster_events`.

## Who subscribes (every table in `supabase_realtime`, 44 on 2026-12-05)

Read from Club Arena `src/` and `server/src` (`.ts`, `.tsx`, `.js`, `.jsx`), the
World Hub (`Smarter-Poker/Smarter-Poker-World-Hub` main) and the live
`realtime.subscription` rows:

- **Engine only** (service_role, one or two subscriptions each):
  `cash_cluster_events` (LightningOperatorEvents), `tournament_manager_wakes`,
  `tournament_bounty_obligations`, `tournament_deal_votes`,
  `weekly_accounting_payout_pauses` (GameServer).
- **No subscriber anywhere:** `wallets` (frozen pool since 2026-08-21).
- Everything else has a browser subscriber in Club Arena and/or the World Hub
  (e.g. `social_messages` in the messenger dock `.jsx`, notice-board tables in
  the World Hub `NoticeBoard.jsx`, `training_pvp_matches` in the World Hub PvP
  lobby).

## What changed (step 1)

Migration `20261205191347_engine_change_feeds_broadcast_to_the_engine`:

- An AFTER trigger on the four engine-only feed tables sends the committed row
  as a PRIVATE Realtime broadcast (`realtime.send`, topic `engine:change-feed`),
  carrying exactly the fields the engine handlers read from `payload.new`. The
  WHEN clauses only skip rows the handlers already discard (consumed wakes;
  bounty states other than pending/settled).
- `wallets` leaves the publication.

Not LISTEN/NOTIFY: a notifying commit takes Postgres's cluster-wide notify lock
through its commit flush, and these rows are written inside Lightning hand,
rebuy and bust commits (`tests/a-hand-commit-never-takes-the-notify-lock.law.test.ts`).
`realtime.send` is a row insert into `realtime.messages`, which Realtime already
streams over its pgoutput slot (16.0M messages since October 4).

Not publication column lists or row filters: Realtime decodes with wal2json,
which ignores both, so they would not reduce the poller's work.

Engine:

- `server/src/services/supabase/engineChangeFeed.ts`: one private broadcast
  channel per process; `connected` only on SUBSCRIBED; a lost channel is
  removed before it is recreated (the client keys channels by topic).
- `GameServer.startTournamentChangeFeeds`: the wake, bounty and deal-vote rows
  go to the SAME handler methods the postgres_changes callbacks call. Boot
  drains once; every feed connect drains (subscribe first, drain second, as
  before); while the feed is down the postgres_changes channels reopen after a
  5 s grace and are retired the moment the feed connects. Realtime reconnects
  never fire while the feed is live.
- `LightningOperatorEvents`: same pattern; operator screens get the same
  `lightning_operator_changed` frames, a resync on every feed connect, and an
  event delivered twice during a hand-over is sent once.

Tournament behaviour: unchanged. `GameServerTournamentChangeFeed.test.ts`
delivers the same wake sequence (insert, insert, re-armed generation,
acknowledgement) through the postgres_changes callback and through the feed and
asserts the admissions are identical, in the same order, started inside the
delivery callback (no queue, no timer), under the receiver's authority context.
A native PG16 run of the migration (throwaway cluster, a writer role without
INSERT on `realtime.messages`) produced the expected 12 broadcasts in commit
order, nothing for a rolled-back write, nothing for a consumed wake or a
`claimed` bounty, no private payload field, and no `pg_notify`.

## Step 2 (separate PR, after the engine release is sealed)

When `/metrics` shows `poker_engine_change_feed_connected 1` and
`poker_engine_change_feed_messages_total` rising, the four tables leave the
publication. Until then the engine still receives them through postgres_changes
as the fallback.
