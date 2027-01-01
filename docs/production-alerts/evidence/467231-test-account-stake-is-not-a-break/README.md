# 467231, 467232, 467233: one Diamond account did not reconcile (2027-01-01 12:35Z)

Read from production, in a read-only transaction, at 13:06:55Z, measured from the same 12:10Z snapshot the 12:35Z check used:

| row              | moved | register moved | difference   |
| ---------------- | ----- | -------------- | ------------ |
| player_diamonds  | 1669  | 1669           | 0            |
| fixture_accounts | -8102 | -8100          | 0 (2 staked) |
| diamond_house    | 0     | 0              | 0            |
| register         |       |                | 0            |
| total            | 1671  | 1669           | **2**        |

- **The 2 Diamonds.** The only open `diamond_spin_days` row of a test account: owner `49b0a758-8da4-4907-83fa-6a5da2d31ab2`, created 12:27:22.842Z, `pending_diamonds` 2.
- **Who played.** Standalone Club Certification 53135652142, whose log at 12:27:23Z reads `"entry":2` and `ownerDay` 0 to 2.
- **The snapshot before it.** 12:10:00Z, `arena_fixture_diamonds` 0.
- **Why only one alert.** `fn_ca_diamond_trial_balance_watch` (:32) does not judge the total row. `fn_ca_diamond_health` (:35) judges every row.

**Limit.** The 12:35Z check kept the count of accounts and not their names. That it was the total row is inferred: the stake was there from 12:27Z, and the same comparison read at 13:06Z shows that row and no other.

**Function text.** Before `2171444b882302c41666eb00bad0682a`, after `c6a2a21cc4760e56278acc314b83c510`. The second was computed from production's own text without installing it, and the test installs the migration on PostgreSQL 16 and gets the same.
