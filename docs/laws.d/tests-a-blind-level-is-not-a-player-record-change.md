# tests/a-blind-level-is-not-a-player-record-change.law.test.ts

A tournament level change (its tables' `stakes`) never publishes the seated players' records: `fn_publish_member_record_context` did it for the whole field under the event's settlement lock, so no hand could save (20261223025218). A status, club, name, tournament or deletion change still publishes, and a cash table still publishes its stakes.
