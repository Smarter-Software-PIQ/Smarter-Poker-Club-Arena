# One Membership Is Read By Its Own Key (2027-01-02)

After the roster fix of the same day was installed, the Cashier of the largest club still took about 200 ms. Measuring it
on production, read only, showed why: `fn_cashier_member_is_active`, which asks about one player in one club, read 25
blocks an asking, 39,114 for 1,530 members.

**Why.** An index that holds a club's members by agent carries this function's exact condition, so the planner answered
from that index alone. Looking for one player in an index ordered by agent reads the whole club's part of it. The
invented busy club did not show it: its index was small enough to hide it.

**Now.** The membership is read first, by its own key, then judged by the same rule. On production's rows: 7,444 blocks
for the same members and the same answers. 22 functions ask it, so each gains.

**What keeps it.** `tests/one-membership-is-read-by-its-own-key.law.test.ts` counts the blocks, old beside new, and
compares every answer. The migration compares 300 real memberships with the old rule before it commits.
