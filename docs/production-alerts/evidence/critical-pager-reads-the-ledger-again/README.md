# critical-pager-reads-the-ledger-again (row 467003)

Read from production on 2027-01-01, read only.

**The scan over 24 hours** (`edge_logs`, `/rest/v1/rpc/fn_sp_critical_scan`, limit 8,000 ms)

| window (UTC)                | calls | timed out |
| --------------------------- | ----- | --------- |
| Dec 31 04:40 to 11:00       | 75    | 0         |
| Dec 31 11:00 to 19:00       | 95    | 0         |
| Dec 31 19:00 to 21:00       | 24    | 3         |
| Dec 31 21:00 to Jan 1 04:00 | 84    | 1         |
| Jan 1 04:00 to 04:20        | 5     | 3         |

Migration 20261231092424 was installed at 11:22Z on December 31.

**Where it was cancelled:** the Postgres log's context for all four January 1 timeouts (01:05, 04:05, 04:15, 04:20) is the seven-day runway read in `fn_sp_midway_free_buy_watch`.

**The read, both warm**

|                  | old        | new                              |
| ---------------- | ---------- | -------------------------------- |
| plan             | Index Scan | Index Only Scan, then 48 lookups |
| pages            | 15,899     | 5,985 + 235                      |
| rows             | 17,605     | 17,605                           |
| total            | 97,013.57  | 97,013.57                        |
| returned credits | 86         | 86, same ids, keys and amounts   |

The same function took 1,936 ms with 3,928 pages read from disk, and 109 ms a few minutes later with none. The new read still visits 6,020 ledger rows written since the last vacuum.
