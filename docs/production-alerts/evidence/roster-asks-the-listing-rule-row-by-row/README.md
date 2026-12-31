# roster-asks-the-listing-rule-row-by-row (alert row 466415)

The digest named one person. `client_error_events` shows the same slow load for eight accounts in one club, Midway, from 2026-12-30 18:00Z to 2026-12-31 07:00Z.

Gateway medians (`edge_logs`), before 17:35Z and after 18:25Z on December 30:

| Call                      | Before             | After          | 95th percentile after |
| ------------------------- | ------------------ | -------------- | --------------------- |
| `ca_club_members_page`    | 271 ms (815 calls) | 3,689 ms (742) | 4,419 ms              |
| `ca_club_members_export`  | 89 ms (49)         | 3,898 ms (8)   | 4,348 ms              |
| `ca_club_members_summary` | 86 ms (663)        | 851 ms (655)   | 1,172 ms              |

One call of `public.fn_ca_listed_player` over Midway's members: 1,290 ms for 1,390 members. The rule behind it, `smarter_private.fn_ca_listed_player`: 435 ms for the same members.

Old and new bodies on production, service role, in self-aborting blocks with the new bodies in `pg_temp` (nothing was written):

```
PROBE md5 beb3f3a2/89acb8fd roster old=4860ms new=587ms rows=733/733 same=f | summary old=850ms new=415ms same=t
PROBE one snapshot: rows 733/733 differing=0 columns=<NULL>
```

The first block read the two rosters about five seconds apart on live balances, so `same=f` there does not compare like with like. The second block reads both in one statement.
