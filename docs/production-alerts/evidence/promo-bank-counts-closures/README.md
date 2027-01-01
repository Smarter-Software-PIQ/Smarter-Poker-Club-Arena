# promo-bank-counts-closures (rows 466928, 466929)

Read from production on 2027-01-01, read only.

`fn_bbj_promo_bank_check()` at 03:19Z: over_swept 18,259.96, explained by March rows 18,097.54, unexplained 162.42.

`chip_transactions` of type `bbj_promo_sweep`, by `metadata->>'reason'`:

| reason                 | rows   | chips                    | smallest | largest   |
| ---------------------- | ------ | ------------------------ | -------- | --------- |
| none (ordinary sweeps) | 10,944 | 84,386.29                |          |           |
| welcome_package_reset  | 154    | 15,400.00                | 100      | 100       |
| abandoned_club_closed  | 4      | 400.00                   | 100      | 100       |
| union_join             | 2      | 68,895.45 (promo part 0) | 100      | 68,795.45 |

- Swept to clubs, old rule: 100,186.29. New rule: 84,386.29. Difference: 15,800.00.
- 18,259.96 - 15,800.00 = 2,459.96, the gap this check reported, and explained, on 2026-09-02 to 2026-09-04.
- The three welcome reset functions raise unless the pool's backup and promo are both 0.

Regression on PostgreSQL 16, using the bodies production holds (pinned by md5): before the migration a returned opening reads as 100 unexplained; after it, 0. An ordinary sweep or a closure with an unknown reason still reads as unexplained.
