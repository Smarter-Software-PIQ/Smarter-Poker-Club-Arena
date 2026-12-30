# community-search-counts-row-by-row (alert 465970)

Read from production on 2026-12-30, 23:05 to 23:12 UTC. Read-only.

**Search response time, API gateway log (`/rest/v1/rpc/fn_community_search`). Every answer was HTTP 200.**

| hour (UTC) | searches | mean origin time |
|---|---|---|
| Dec 29 23:00 to Dec 30 03:00 | 16 | 48 to 99 ms |
| Dec 30 04:00 and 05:00 | 6 | 857 and 882 ms |
| Dec 30 08:00 | 72 | 5,431 ms |
| Dec 30 19:00 | 10 | 6,755 ms |

**The player count on its own, `EXPLAIN (ANALYZE, BUFFERS)`**

| form | time | buffers | count |
|---|---|---|---|
| live: `fn_ca_listed_player(p.id)` per profile | 8,122 ms | 132,658 | 1,987 |
| one read of the same conditions | 133 ms | 16,303 | 1,987 |

**Bodies replaced or relied on**

- `public.fn_community_search(text,text,integer)`: md5 `c230dba7af0b0fb736d271dba75bbd58`
- `smarter_private.fn_ca_listed_player(uuid)`: md5 `c4603c1e44f2de09c07bdc9430bf91e5`

`native-proof.txt` is the database proof's output on PostgreSQL 16.
