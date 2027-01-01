# Reconstruct the two missing meter transitions and 31 short burn readings

The register and meter compare at the **same snapshot**, excluding post-cut activity.
The question is whether that difference agrees with lifetime measured drift.
At 20:05 UTC on December 27, 2026 the register at the cut held 198,377,986.21
and the meter read 198,369,708.60. Their difference was -8,277.61.
The two readers instead summed only non-null hourly observations (-15,395.45)
plus the inverse of the opening corrections (+2,750.39). That produced
-12,645.06 and a second discrepancy of 4,367.45. No chip transfer follows from this discrepancy.

## Where each cent enters the comparison

- Cut 224 (September 9, 07:05 UTC) moved from 193,142,979.55 to
  193,144,213.30 without net issuance. The change to escrow-liability-v2
  left the hourly drift NULL, dropping 1,233.75. Measured tournament
  liability fell by 6,306.38 against a journal decline of 7,504.90.
  The 1,198.52 difference corresponds to retaining terminal escrow until paid.
  One unsettled add-on of 35.07 at cut 223 resolved at 06:05:12.818621.
  The remaining 0.16 is the net treasury and pool difference. The immediately
  preceding interval has the opposite differences in these stores, including the
  two 180.00 suspense corrections in the later journal.
- Cut 282 (September 11, 16:10 UTC) moved from 193,141,252.31 to
  193,144,232.26 without net issuance. The change to ticket-escrow-v3
  dropped 2,979.95. The ticket store first included 2,910.00. Felt grew by
  64.45 more than its journal movement, matching the outstanding add-on at
  cut 281 resolved at 16:05:16.736454. Union rake and BBJ balances differed
  from journal movement by +5.00 and +0.50, reversing -5.00 and -0.50
  in the prior interval.
- The last respective hand postings before 223 and 281 match 0.10 + 0.06
  and 5.00 + 0.50, 77 and 70 milliseconds before the readings. Commit
  timestamps were unavailable and another earlier hand also matches 5.50.
  The store reversals are measurable. A specific commit order is unproved.
  The overview exposes the full transition amounts as historical movement.
- Cuts 296, 945 and 1185 had zero net drift after subtracting issuance and
  retirement. The last two had net register flows of 688,458.55 and -11.98.
  Counting raw deltas would turn those into false alarms.
- Across 31 intervals before the October 2 lookback, 55,349 burn rows
  matched their chip journal entries in identity, date, amount and destination.
  The settled totals exceeded what the snapshots saw by 153.75. Transaction
  start is the ledger timestamp. A transaction still open at the reading
  could be missed on both sides of the cut. Historical readings only kept
  aggregates. They cannot prove which individual concurrent legs were invisible.

Result at this cut: -12,645.06 + 1,233.75 + 2,979.95 + 153.75 = -8,277.61.
A zero second discrepancy means the two calculations agree. Historical drift
remains visible. No changes to custody, journal legs or original snapshots.

## Evidence and guards

Both RPCs consume the same bounded history. A basis change needs a preceding
reading at or after the baseline, a distinct non-null new basis and a null
hourly drift. Subtract mint and late mint, add burn and late burn. A recorded
drift takes precedence. Count a legacy short reading only when the exact cut,
original burn, settled count and amount all match and neither lookback nor
restatement is present. A new unmatched burn cannot qualify itself. This
uses the register's covering index. A row identity digest on the interactive
path took 5.1 seconds versus 48 milliseconds for the window aggregates.

The isolated PostgreSQL test runs the predecessor, verifies its failure,
installs the migration and compares both readers. It tests mismatched windows,
an unrelated NULL, restatement, both roles, stale meter and post-cut activity.

The read-only evidence query below reproduces the journal cross-check.
Each bad count was zero. Digests fingerprint the ordered journal identifiers
and amounts for comparison without publishing player records.

```sql
with s as (
  select id,taken_at,lag(taken_at) over(order by taken_at) lo, burn_since_prev,mint_since_prev from ca_supply_snapshots),
legs as materialized (select s.id,s.taken_at,s.burn_since_prev,s.mint_since_prev,m.action,m.chip_ledger_id,m.amount,m.created_at,m.reason from s join ca_mint_ledger m on m.created_at>s.lo and m.created_at<=s.taken_at and m.asset='chips' where s.id in (456,505,544,643,644,645,647,651,656,665,672,680,685,686,689,700,715,718,722,729,730,732,734,740,742,751,753,760,761,764,766))
select legs.id,legs.taken_at, count(*) n,count(*) filter(where l.id is null or l.amount is distinct from legs.amount or l.created_at is distinct from legs.created_at or l.to_type not in ('system_burn','chip_retirement')) bad, legs.burn_since_prev recorded,sum(l.amount) journal,
  md5(string_agg(l.id::text||':'||l.amount::text,',' order by l.id)) evidence
from legs left join chip_ledger l on l.id=legs.chip_ledger_id
where legs.action='burn' group by 1,2,5 order by 1;
```

| Cut | Legs |   Original |    Settled | Difference | Journal digest                   |
| --: | ---: | ---------: | ---------: | ---------: | :------------------------------- |
| 456 | 2801 |    5344.06 |    5348.36 |       4.30 | cd5183a55605e82346c12281660a779a |
| 505 | 1562 |    2121.32 |    2125.07 |       3.75 | 8483976634ad9d38132bcf36873fb4d0 |
| 544 | 1109 |    3115.61 |    3116.81 |       1.20 | e1c495085c5aea24008e547299bba55f |
| 643 | 1231 |    3991.33 |    3994.45 |       3.12 | 132efcf14fc3772efbadaabbc23a32be |
| 644 | 1833 |    4093.08 |    4093.80 |       0.72 | 7365086173b92390f725c0f6fa378170 |
| 645 | 2258 |    4645.27 |    4648.74 |       3.47 | b7d4bbfa753cc227229537827fa4f4bc |
| 647 | 2389 |    4444.39 |    4445.59 |       1.20 | 79015de34ab774c6c604dca456db4f45 |
| 651 | 1371 |    2761.70 |    2762.20 |       0.50 | 3e0fb5003b41e18514eef01a925f47ad |
| 656 | 1244 | 1202080.88 | 1202081.08 |       0.20 | c7f4bbd2f67a08bbe766e4af4bf7b614 |
| 665 |  825 |  601647.91 |  601654.11 |       6.20 | e704efbafd08ac905ee549ff1a26df32 |
| 672 |  474 |  901320.96 |  901322.16 |       1.20 | 9870815cb181e666ab1e91139d354aba |
| 680 | 1119 |    3383.10 |    3385.10 |       2.00 | 852ebacbd624b7b4fe9fa7a52d0e0b64 |
| 685 | 1158 |    2493.53 |    2495.93 |       2.40 | 19961c55ccbdc0b4e373574e955649a0 |
| 686 | 1028 |    2091.98 |    2101.98 |      10.00 | 6ab5584a8c19f03a8af1c61bf8c11206 |
| 689 |  708 | 1101370.77 | 1101371.25 |       0.48 | 864cae8c618851ba3fde94bd59fbf5c5 |
| 700 | 1364 | 1202721.07 | 1202722.07 |       1.00 | 8f1881fabf742240851026087ef21598 |
| 715 | 1973 |  603971.65 |  603972.85 |       1.20 | a41a0975234bb82e471cc8b62ae39e04 |
| 718 | 5008 |  610326.47 |  610326.95 |       0.48 | 02b7fdcd7c0dbb720850067985f6a0cd |
| 722 | 2368 |    5166.77 |    5168.77 |       2.00 | 19541b74360be806e02812197bc415c8 |
| 729 | 1336 |    3643.37 |    3643.90 |       0.53 | 32020da541451f34c2a8b5a62c1e0bdf |
| 730 | 1374 |    3704.44 |    3728.44 |      24.00 | b8b369e412acbea0cce8ad4d58047c1e |
| 732 | 1329 |  303161.11 |  303163.11 |       2.00 | 9c22ebb6ed72381ee2e1207816c84749 |
| 734 | 1205 |  602580.46 |  602585.46 |       5.00 | 2fa03c576ea1843395d27d6387cfbe21 |
| 740 | 2144 |    4398.59 |    4401.09 |       2.50 | 9b53fe7663541c0aa3be001a2f3cd15a |
| 742 | 2101 |  304432.72 |  304456.72 |      24.00 | 6fff72ac97914b2d7dc8793827db03d2 |
| 751 | 1452 |    3829.99 |    3830.71 |       0.72 | 8cc775a2f6e16ea36eb67b07613936ed |
| 753 | 1247 |    3157.97 |    3158.45 |       0.48 | 895e057756b44af208131133bc7b1844 |
| 760 | 2103 |  603876.67 |  603876.77 |       0.10 | a8ad091bca960c062570992723aa3f14 |
| 761 | 2329 |  203979.65 |  204003.65 |      24.00 | b1b5180de4c5cfeb3fd12b65aa103024 |
| 764 | 4321 |  207968.89 |  207992.89 |      24.00 | 784d45878acd28a75555a3329ceacd94 |
| 766 | 2585 |  404166.15 |  404167.15 |       1.00 | a44717a9c354bfa9f77bcbc1c37b0b9a |
