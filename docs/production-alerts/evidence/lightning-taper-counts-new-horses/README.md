# lightning-taper-counts-new-horses (alert 463577, 2026-12-24)

Read from production between 10:20 and 10:24 UTC. Nothing was written.

| game                    | last pre-closing session ended | Horses sat down again       | alert                                  |
| ----------------------- | ------------------------------ | --------------------------- | -------------------------------------- |
| NLH .50/1 (`57ca90e4`)  | 08:00:29Z                      | six, 08:49:15Z to 08:49:17Z | 08:50:00Z, "50 min after taper ended"  |
| PLO4 .50/1 (`f26f6efa`) | 08:03:14Z                      | six, 10:19:37Z to 10:19:40Z | 10:20:00Z, "140 min after taper ended" |

Source: `cash_player_session` by `cluster_id`. The NLH alert closed at 09:05Z, after that table's sessions ended at 09:00:27Z.
On 2026-12-23 both games also opened a six-seat table after closing and ran it for over three hours.

Installed function before the fix: `md5(pg_get_functiondef(...))` = `c9783e3e5f8208543e3a0638ba51bc5d`. The copy in
migration `20261222204500` gives the same value on PostgreSQL 16.
