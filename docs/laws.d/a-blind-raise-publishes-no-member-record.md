# tests/a-blind-raise-publishes-no-member-record.law.test.ts

A blind raise publishes no member record (2026-12-23): `fn_publish_member_record_context` ignores a change that touches only the `stakes` of a tournament table, because that runs while the event's settlement lane is held and once cost 5.5 s for 802 players; every other tournament table change, every cash table change and a club rename still publish.
