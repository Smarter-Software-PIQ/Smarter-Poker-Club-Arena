# hand-audit-scans-the-question-cache

Read on production (project PokerIQ-Production), 2027-01-01 01:07Z to 01:12Z. Every query was a read.

| reading                                              | value                                                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pg_stat_statements`, the lookup's statement         | 3,673 calls, mean 1,057 ms, max 4,849 ms, 154,428 pages hit + 227 read a call, 3,882 s in all       |
| `EXPLAIN` of one lookup (values written in, not run) | `Parallel Seq Scan on training_question_cache`, 2 workers planned                                   |
| table                                                | 85,489 rows, 188 MB heap, 1,182 MB in all                                                           |
| indexes on `question_data`                           | none                                                                                                |
| lookups a minute, gateway log                        | 01:03Z 247, 01:04Z 366, 01:05Z 147, 01:08Z 275; 16:22Z to 16:25Z on December 31: 168, 142, 164, 147 |

**Did it cause alerts 466803 to 466806?** Not shown. Those fired at 01:05Z to 01:06Z, as play resumed after the 01:00Z cutover. Other callers' replies, with the lookups left out:

| time (30 s)      | lookups | median | 95th percentile |
| ---------------- | ------- | ------ | --------------- |
| 01:03:00Z        | 68      | 28 ms  | 120 ms          |
| 01:03:30Z        | 179     | 78 ms  | 484 ms          |
| 01:04:00Z        | 172     | 90 ms  | 161 ms          |
| 01:05:00Z resume | 83      | 109 ms | 442 ms          |
| 01:06:00Z        | 0       | 98 ms  | 388 ms          |
| 01:08:30Z        | 153     | 98 ms  | 220 ms          |

The same load on December 31 from 16:22Z to 16:25Z did not change other callers' 95th percentile (176 to 207 ms, against 159 to 187 ms before it).

The index has not been built on production. Its effect there is not measured.
