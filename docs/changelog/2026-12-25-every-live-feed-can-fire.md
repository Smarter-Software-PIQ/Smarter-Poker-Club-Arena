# Every live feed can fire (2026-12-25)

## What was wrong

Four live-update listeners in the client joined, reported SUBSCRIBED and could
never deliver anything, because the table each one named is not in the
`supabase_realtime` publication:

| Screen                          | Table                       | Why it was dead           |
| ------------------------------- | --------------------------- | ------------------------- |
| Join buttons (`useEntryFreeze`) | `ca_emergency_money_freeze` | never published           |
| Join buttons (`useEntryFreeze`) | `maintenance_windows`       | does not exist            |
| Club members                    | `audit_trail`               | dropped by 20261223151500 |
| Union dashboard, union page     | `unions`                    | dropped by 20261223151500 |

20261223151500 dropped the last two because no browser held a subscription at
that moment, while the pages that open one were still in the source. Nothing
compared the client with the publication before a merge.

## Fix

- **Emergency money freeze.** The table's own trigger sends an empty signal on
  the private topic `platform-freeze` when a freeze opens or clears. Each client
  then asks `fn_platform_frozen()`, which stays the only answer. The Join
  buttons hold and release at once; before, a player learned of a freeze by
  being refused and was held up to 15 seconds after it cleared. The maintenance
  break keeps its own path, the engine's lobby broadcast.
- **Club members.** The page listens to `player-history:<club>`, the signal the
  audit journal already sends to staff for the same events.
- **Unions.** An open union page re-reads once a minute while on screen.
  `unions` is one very wide row rewritten by every settlement, so publishing it
  again is not the answer.

## What stops it coming back

`tests/every-live-feed-can-fire.law.test.ts` compares every subscription in
`src/` with the recorded publication (`scripts/ci/realtime-published-tables.json`)
on the pull request, and refuses a migration that changes the publication
without changing the record. `check-realtime-publication.mjs` compares the record
with production.

The eleven tables kept out by measurement keep their existing polls.
