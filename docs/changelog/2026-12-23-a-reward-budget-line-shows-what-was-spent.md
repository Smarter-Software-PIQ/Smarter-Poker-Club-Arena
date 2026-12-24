# A reward budget line shows what was spent

Migration `20261223071429`. Stacked on `20261223065439`, the activity cap, and installs in the
daily maintenance break because it renames a column every diamond award writes beside.

## What was wrong

Every line of `diamond_reward_budgets` read 0 spent, from October on. The spending was counted
all along: `ca_diamond_engine_spend` holds one row per award, 8,443,497 diamonds in December.

Until 2026-09-08 each award added to `spent_diamonds`. One row per engine per month lost 5,860
awards to lock timeouts, so the count moved to the ledger. The old column stayed as a frozen
opening figure and kept its name. It is right for five September lines and 0 for every line
opened since.

## What changed

- The column is `issued_before_ledger`. A reader of the old name gets an error, not a 0.
- The spending is `fn_ca_diamond_engine_spent`, which `fn_ca_diamond_budget_reality`, the
  trial balance and the health report already read.
- The plans are set from measured issuance.

| Line                     |     October |  November | 1 To 23 December | December Plan | January Plan |
| ------------------------ | ----------: | --------: | ---------------: | ------------: | -----------: |
| daily_challenges         |   5,955,174 | 6,317,995 |        4,885,008 |     6,600,000 |    6,000,000 |
| daily_mission_milestones |   1,111,650 | 1,377,050 |        1,176,900 |     1,300,000 |    1,000,000 |
| catalog_v2               |     271,717 |   125,111 |           52,168 |        80,000 |      150,000 |
| mint                     | 102,040,000 | 2,171,300 |        2,181,000 |     2,250,000 |      100,000 |
| signup                   |      20,000 |    13,500 |           69,000 |        95,000 |      100,000 |
| qualified_referrals      |      33,000 |    24,500 |           64,500 |        90,000 |      100,000 |
| referrals                |       6,600 |     4,900 |           12,900 |        18,000 |       20,000 |
| trivia                   |          35 |        24 |               83 |         1,000 |        5,000 |

January assumes the activity cap is installed and the lifetime grant has stopped for horses.
Later months carry it forward.

## What a budget does when it is passed

It reports. It refuses nobody. Ruling 21 stands: a pot shared between players would refuse
whoever came last for what others earned. The limits that refuse are per person.
